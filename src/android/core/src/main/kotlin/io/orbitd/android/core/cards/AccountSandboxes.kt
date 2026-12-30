package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatNumber
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.roundToInt

/**
 * One sandbox in the account-wide Settings → Sandboxes list (`GET /api/sandboxes/account`, docs/sandbox-design.md §9).
 * Mirrors web `src/web/src/lib/sandboxRows.ts` (`SandboxView`) and OrbitKit `AccountSandboxes.swift`.
 */
data class AccountSandbox(
    val id: String,
    val state: String,
    val runsForSessionId: String? = null,
    val runsForSessionTitle: String? = null,
    val createdAt: String,
    val purpose: String? = null,
    val imageRef: String,
    val imageDigest: String? = null,
    val cpuMillis: Int = 2000,
    val memoryMiB: Int = 4096,
    val diskGiB: Int = 10,
    val diskUsedBytes: String? = null,
    val stopReason: String? = null,
    val stopsAt: String? = null,
    val purgeAt: String? = null,
    val purgedAt: String? = null,
    val purgeReason: String? = null,
    val failure: String? = null,
    val seedFailure: String? = null,
    val queuePosition: Int? = null,
    val queuedAt: String? = null,
    val queueEndsAt: String? = null,
    /** When its latest run started (a wake starts a new one); null until it has run, or from an older apiserver. */
    val runStartedAt: String? = null,
    /** When it last stopped; null while it runs or wakes. */
    val stoppedAt: String? = null,
    /** When it was asked for: the create call, or the latest wake call. Null from an older apiserver. */
    val requestedAt: String? = null,
    /** `LINUX`, `ANDROID`, `WINDOWS` or `MACOS`; null from an apiserver that predates kinds, which is Linux. */
    val kind: String? = null,
    /** An Android, Windows or macOS machine's profile (`api36-phone`, `win11-dev`, `macos26-dev`); null for Linux. */
    val profile: String? = null,
) {
    val deleted: Boolean get() = state == "PURGED"
    val isAndroid: Boolean get() = kind == "ANDROID"
    val isWindows: Boolean get() = kind == "WINDOWS"
    val isMacos: Boolean get() = kind == "MACOS"
    /** Android, Windows and macOS machines are discarded on stop: no disk is kept, and they cannot be woken (web `isEphemeral`). */
    val isEphemeral: Boolean get() = isAndroid || isWindows || isMacos
}

/** One lifecycle event from `GET /api/sandboxes/:id/history`. */
data class SandboxEvent(
    val id: String,
    val kind: String,
    val at: String,
    val stopReason: String? = null,
    val purgeReason: String? = null,
    val detail: String? = null,
    val queueOutcome: String? = null,
    val waitedMs: Int? = null,
)

/** One sandbox's share of core-hours in a month (`GET /api/sandboxes/usage`). */
data class SandboxShare(
    val sandboxId: String,
    val purpose: String? = null,
    val imageRef: String,
    val coreHours: Double,
)

/** One month of core-hours (`GET /api/sandboxes/usage`). */
data class SandboxMonthUsage(
    val month: String,
    val coreHours: Double,
    val sandboxes: List<SandboxShare> = emptyList(),
    val days: List<SandboxDayUsage>? = null,
)

/** One day in the current month, in the time zone the usage was asked for in (`GET /api/sandboxes/usage?tz=`). */
data class SandboxDayUsage(
    val day: String,
    val coreHours: Double,
    val sandboxes: Int,
)

/** Account-wide sandbox usage summary (`GET /api/sandboxes/usage`). */
data class SandboxUsage(
    val asOf: String,
    val months: List<SandboxMonthUsage> = emptyList(),
    val sandboxes: List<SandboxShare> = emptyList(),
    val days: List<SandboxDayUsage>? = null,
    /** The types of sandbox this server has turned on (`LINUX`, `WINDOWS`, `ANDROID`, `MACOS`); empty from an older apiserver. */
    val kinds: List<String> = emptyList(),
    /** Each type's own months and days (docs/sandbox-design.md S39); null from an older apiserver, whose account page
     *  cannot be narrowed to a type either. */
    val byKind: Map<String, List<SandboxMonthUsage>>? = null,
) {
    /** The types this build can name, in the order the server gave them. */
    val types: List<SandboxOs> get() = kinds.mapNotNull { SandboxOs.of(it) }

    /** The same usage, of one type alone; null when the server does not tell it apart. It carries no sandbox's share. */
    fun narrowed(os: SandboxOs): SandboxUsage? =
        byKind?.get(os.name)?.let { SandboxUsage(asOf = asOf, months = it, kinds = kinds) }
}

/** One page of the account's sandboxes (`GET /api/sandboxes/account/page`), and how many there are in all. */
data class AccountSandboxPage(val items: List<AccountSandbox>, val nextCursor: String?, val total: Int)

/** A type of sandbox, and what it is for in a few words (web `SANDBOX_OS`, docs/mocks/sandbox-os-label), as catalog keys. */
enum class SandboxOs(val titleKey: String, val useKey: String) {
    LINUX(Settings.sandboxesOsLinuxName, Settings.sandboxesOsLinuxUse),
    WINDOWS(Settings.sandboxesOsWindowsName, Settings.sandboxesOsWindowsUse),
    ANDROID(Settings.sandboxesOsAndroidName, Settings.sandboxesOsAndroidUse),
    MACOS(Settings.sandboxesOsMacosName, Settings.sandboxesOsMacosUse);

    /** Its name ("Linux", "Windows", "Android", "macOS" — the system's own name in every language). */
    fun title(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = l10n.t(titleKey)

    /** What it is for ("Any container image"). */
    fun use(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = l10n.t(useKey)

    /** Whether a row is of this type. A payload from before kinds is Linux. */
    fun matches(row: AccountSandbox): Boolean = of(row.kind) == this

    /** "All macOS sandboxes", "No Android sandbox is running or starting.", "No Android sandbox yet.": the lists' words
     *  while the page is narrowed to this type (web `SandboxesPage.tsx`). */
    fun allLabel(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = l10n.t(Settings.sandboxesTypeAll, mapOf("type" to title(l10n)))
    fun emptyRunning(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        l10n.t(Settings.sandboxesTypeEmptyRunning, mapOf("type" to title(l10n)))
    fun emptyHistory(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        l10n.t(Settings.sandboxesTypeEmptyHistory, mapOf("type" to title(l10n)))

    companion object {
        /** A payload from before kinds is Linux; null for a kind this build does not know. */
        fun of(kind: String?): SandboxOs? = if (kind == null) LINUX else entries.firstOrNull { it.name == kind }

        /** "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev" (web `machineLabel`). */
        internal fun label(kind: String?, detail: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
            listOfNotNull(of(kind)?.title(l10n), detail).joinToString(" · ")
    }
}

/** Requested CPU/memory plus disk reading on a running/seeding sandbox row (web `SandboxResourceStrip`). */
data class SandboxResourceStrip(
    val cpu: String,
    val memory: String,
    val diskDetail: String,
    val diskPercent: Int?,
    val diskWarn: Boolean,
)

/**
 * Pure formatting, ordering, copy, JSON decoding, and chart math for Settings → Sandboxes on Android.
 * Exact parity with web `src/web/src/pages/settings/SandboxesPage.tsx`, `SandboxUsageCharts.tsx`,
 * `src/web/src/lib/sandboxRows.ts`, and OrbitKit `AccountSandboxes.swift`.
 */
object AccountSandboxes {
    private val en = OrbitL10n(UiLanguage.EN)

    // MARK: - Copy

    val SANDBOX_TYPES_HEADER: String get() = en.t(Settings.sandboxesTypesHeader)
    val TITLE: String get() = en.t(Settings.pageSandboxes)
    val PAGE_DESCRIPTION: String get() = en.t(Settings.sandboxesPageDescription)
    val ENABLE_TITLE: String get() = en.t(Settings.sandboxesEnableTitle)
    val ENABLE_DESCRIPTION: String get() = en.t(Settings.sandboxesDescription)
    val THIS_MONTH_FALLBACK: String get() = en.t(Settings.sandboxesThisMonth)
    val CORE_HOURS_UNIT: String get() = en.t(Settings.sandboxesCoreHoursUnit)
    val BY_DAY_TITLE: String get() = en.t(Settings.sandboxesByDay)
    val HERO_NOTE: String get() = en.t(Settings.sandboxesHeroNote)
    val RUNNING_AND_PENDING_HEADER: String get() = en.t(Settings.sandboxesRunningAndPending)
    val EMPTY_RUNNING: String get() = en.t(Settings.sandboxesEmptyRunning)
    val LOADING: String get() = en.t(Settings.sandboxesLoading)
    val PREVIOUS_MONTH: String get() = en.t(Settings.sandboxesPrevMonth)
    val NEXT_MONTH: String get() = en.t(Settings.sandboxesNextMonth)
    val HISTORY_HEADER: String get() = en.t(Settings.sandboxesHistory)
    val ALL_SANDBOXES_LABEL: String get() = en.t(Settings.sandboxesAllSandboxes)
    val EMPTY_HISTORY: String get() = en.t(Settings.sandboxesEmptyHistory)
    val STOP_BUTTON: String get() = en.t(Settings.sandboxesStop)
    val STOP_TITLE: String get() = en.t(Settings.sandboxesStopTitle)
    val STOP_DESCRIPTION: String get() = en.t(Settings.sandboxesStopLinuxDesc)
    val ANDROID_STOP_COPY: String get() = en.t(Settings.sandboxesAndroidStopCopy)
    val WINDOWS_STOP_COPY: String get() = en.t(Settings.sandboxesWindowsStopCopy)
    val MACOS_STOP_COPY: String get() = en.t(Settings.sandboxesMacosStopCopy)
    val STOP_CONFIRM: String get() = en.t(Settings.sandboxesStop)
    val TURN_OFF_CONFIRM: String get() = en.t(Settings.sandboxesTurnOffConfirm)
    val HISTORY_BUTTON: String get() = en.t(Settings.sandboxesHistoryButton)
    val HIDE_HISTORY_BUTTON: String get() = en.t(Settings.sandboxesHideHistoryButton)
    val HISTORY_LOAD_FAILED: String get() = en.t(Settings.sandboxesHistoryLoadFailed)
    val STOP_WAITING: String get() = en.t(Settings.sandboxesStopWaiting)
    val DELETE_MENU: String get() = en.t(Settings.sandboxesDeleteMenu)
    val DELETE_CONFIRM: String get() = en.t(Settings.sandboxesDeleteConfirm)
    val CANCEL: String get() = en.t(Common.cancel)
    val FOR_YOUR_OWN_TERMINAL: String get() = en.t(Settings.sandboxesForOwnTerminal)
    val UNTITLED_CONVERSATION: String get() = en.t(Settings.sandboxesUntitledConversation)
    const val A_SANDBOX = "A sandbox"
    val COULD_NOT_LOAD: String get() = en.t(Settings.sandboxesCouldNotLoad)

    // MARK: - Preference

    /** Absent or non-false reads as on (`sandboxesEnabled !== false`). */
    fun sandboxesOn(preferences: JsonObject?): Boolean =
        (preferences?.get("sandboxesEnabled") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull != false

    // MARK: - State classification & ordering

    enum class DotKind { LIVE, PENDING, STOPPED, FAILED, PURGED }

    val settledStates: Set<String> = setOf("RUNNING", "STOPPED", "CANCELLED", "FAILED", "PURGED")
    val meteredStates: Set<String> = setOf("RUNNING", "SEEDING")
    val startingStates: Set<String> = setOf("RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING")
    val pendingStates: Set<String> = setOf(
        "RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING", "STOPPING", "QUEUED",
    )

    fun dotKind(state: String): DotKind = when {
        state in meteredStates -> DotKind.LIVE
        state in pendingStates -> DotKind.PENDING
        state == "FAILED" -> DotKind.FAILED
        state == "PURGED" -> DotKind.PURGED
        else -> DotKind.STOPPED
    }

    fun hasTransitioning(rows: List<AccountSandbox>): Boolean = rows.any { it.state !in settledStates }

    /** Running and on their way first, then every ended one, however it ended; newest first within each. */
    fun groupRank(state: String): Int = when (state) {
        "STOPPED", "CANCELLED", "FAILED", "PURGED" -> 1
        else -> 0
    }

    fun orderedHistory(rows: List<AccountSandbox>): List<AccountSandbox> =
        rows.withIndex().sortedWith(compareBy<IndexedValue<AccountSandbox>> { groupRank(it.value.state) }.thenBy { it.index }).map { it.value }

    data class ActiveRow(val row: AccountSandbox, val coreHours: Double)

    /** Running and pending rows: running or on their way, queued ones included, metered first, then largest share. */
    fun activeRows(rows: List<AccountSandbox>, currentMonth: SandboxMonthUsage?): List<ActiveRow> {
        val shareOf = currentMonth?.sandboxes?.associate { it.sandboxId to it.coreHours }.orEmpty()
        return rows
            .filter { groupRank(it.state) == 0 }
            // A queued one adds nothing while it waits, so it shows no share until it runs again.
            .map { ActiveRow(it, if (it.state == "QUEUED") 0.0 else shareOf[it.id] ?: 0.0) }
            .sortedWith(compareByDescending<ActiveRow> { if (it.row.state in meteredStates) 1 else 0 }.thenByDescending { it.coreHours })
    }

    /** Sandboxes turning the account switch off would stop: every one running or on its way to running. */
    fun stoppedByTurningOff(rows: List<AccountSandbox>): List<AccountSandbox> {
        val inactive = setOf("STOPPING", "STOPPED", "CANCELLED", "FAILED", "PURGED")
        return rows.filter { it.state !in inactive }
    }

    data class HomeRowValue(val text: String, val active: Boolean)

    /** Settings Home row trailing value: "Off" when disabled, "N running" / "N queued" when active, null when idle. */
    fun homeRowValue(enabled: Boolean, rows: List<AccountSandbox>?, l10n: OrbitL10n = en): HomeRowValue? {
        if (!enabled) return HomeRowValue(l10n.t(Settings.sandboxesHomeOff), false)
        if (rows == null) return null
        val running = rows.count { it.state in meteredStates || (groupRank(it.state) == 0 && it.state != "QUEUED" && it.state != "STOPPING") }
        val queued = rows.count { it.state == "QUEUED" }
        return when {
            running > 0 && queued > 0 -> HomeRowValue(l10n.t(Settings.sandboxesHomeRunningQueued, mapOf("running" to running, "queued" to queued)), true)
            running > 0 -> HomeRowValue(l10n.t(Settings.sandboxesHomeRunning, mapOf("count" to running)), true)
            queued > 0 -> HomeRowValue(l10n.t(Settings.sandboxesHomeQueued, mapOf("count" to queued)), true)
            else -> null
        }
    }

    // MARK: - Formatting

    fun purposeLine(row: AccountSandbox): String? = row.purpose?.trim()?.takeIf { it.isNotEmpty() }

    /** The image's short name: its last path component with its tag, without the registry or a digest it carries. */
    fun imageName(imageRef: String): String =
        imageRef.substringBefore('@').substringAfterLast('/').ifEmpty { imageRef }

    /** What a sandbox runs, after its system's name: an Android, Windows or macOS machine's profile, else its image. */
    fun machineDetail(row: AccountSandbox): String? =
        if (row.isEphemeral) row.profile?.takeIf { it.isNotEmpty() } else imageName(row.imageRef)

    fun machineLabel(row: AccountSandbox, l10n: OrbitL10n = en): String = SandboxOs.label(row.kind, machineDetail(row), l10n)

    /** What Stop's question in Settings says it does (web `BillRow`). */
    fun stopDescription(row: AccountSandbox, l10n: OrbitL10n = en): String = when (row.kind) {
        "WINDOWS" -> l10n.t(Settings.sandboxesStopEphemeralDesc, mapOf("copy" to l10n.t(Settings.sandboxesWindowsStopCopy)))
        "MACOS" -> l10n.t(Settings.sandboxesStopEphemeralDesc, mapOf("copy" to l10n.t(Settings.sandboxesMacosStopCopy)))
        "ANDROID" -> l10n.t(Settings.sandboxesStopEphemeralDesc, mapOf("copy" to l10n.t(Settings.sandboxesAndroidStopCopy)))
        else -> l10n.t(Settings.sandboxesStopLinuxDesc)
    }

    fun billName(row: AccountSandbox, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String {
        purposeLine(row)?.let { return it }
        val day = parseInstant(row.createdAt)?.let { formatShortDay(it, zone, l10n) }.orEmpty()
        return l10n.t(Settings.sandboxesBillMade, mapOf("name" to machineLabel(row, l10n), "date" to day))
    }

    fun diskLine(row: AccountSandbox, l10n: OrbitL10n = en): String {
        val total = "${row.diskGiB} GB"
        val bytes = row.diskUsedBytes?.toDoubleOrNull() ?: return l10n.t(Settings.sandboxesDiskSize, mapOf("gb" to row.diskGiB))
        val gib = bytes / GIB
        val size = if (gib >= 1.0) {
            "${formatOneDecimal(gib)} GB"
        } else {
            "${max(1, (bytes / MIB).roundToInt())} MB"
        }
        return l10n.t(Settings.sandboxesDiskOf, mapOf("used" to size, "total" to total))
    }

    /** The disk as Settings says it; null for an Android, Windows or macOS machine, which keeps none. */
    fun accountDiskLine(row: AccountSandbox, l10n: OrbitL10n = en): String? = when {
        row.isEphemeral -> null
        row.deleted -> l10n.t(Settings.sandboxesDiskSize, mapOf("gb" to row.diskGiB))
        else -> diskLine(row, l10n)
    }

    fun stateLine(row: AccountSandbox, l10n: OrbitL10n = en): String {
        if (row.isAndroid && row.state == "PURGED") {
            return row.stopReason?.let {
                l10n.t(Settings.sandboxesStateStoppedDeviceDiscarded, mapOf("reason" to stopWord(it, l10n)))
            } ?: l10n.t(Settings.sandboxesStateDeviceDiscarded)
        }
        if ((row.isWindows || row.isMacos) && row.state == "PURGED") {
            return row.stopReason?.let {
                l10n.t(Settings.sandboxesStateStoppedFilesDeleted, mapOf("reason" to stopWord(it, l10n)))
            } ?: l10n.t(Settings.sandboxesStateFilesDeleted)
        }
        // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its time kept
        // (docs/windows-sandbox-design.md §D2).
        if (row.isEphemeral && row.state == "STOPPING" && row.stopReason == null) return l10n.t(Settings.sandboxesStateResetting)
        val word = stateWord(row.state, l10n)
        if ((row.state == "STOPPED" || row.state == "CANCELLED") && row.stopReason != null) {
            return "$word: ${stopWord(row.stopReason, l10n)}"
        }
        return word
    }

    private fun clock(iso: String, zone: ZoneId = ZoneId.systemDefault()): String? =
        parseInstant(iso)?.let { CLOCK.format(it.atZone(zone)) }

    fun timeLine(row: AccountSandbox, now: Instant, zone: ZoneId = ZoneId.systemDefault(), withStart: Boolean = true, l10n: OrbitL10n = en): String? {
        if (row.state == "QUEUED") {
            return listOfNotNull(
                l10n.t(Settings.sandboxesWaitingForRoom),
                row.queuePosition?.let { l10n.t(Settings.sandboxesPosition, mapOf("pos" to it)) },
                row.queuedAt?.let { clock(it, zone) }?.let { l10n.t(Settings.sandboxesSinceClock, mapOf("time" to it)) },
            ).joinToString(" · ")
        }
        if (row.state == "RUNNING" && row.stopsAt != null) {
            val at = parseInstant(row.stopsAt) ?: return null
            val started = if (withStart) row.runStartedAt?.let { clock(it, zone) }?.let {
                l10n.t(Settings.sandboxesStartedClock, mapOf("time" to it))
            } else null
            val minutes = max(0, ceil((at.toEpochMilli() - now.toEpochMilli()) / 60_000.0).toInt())
            val h = minutes / 60
            val m = minutes % 60
            val left = when {
                minutes < 1 -> if (started == null) l10n.t(Settings.sandboxesStopsNow) else l10n.t(Settings.sandboxesStopsNowLower)
                h > 0 -> l10n.t(Settings.sandboxesTimeLeftHours, mapOf("hours" to h, "minutes" to m))
                else -> l10n.t(Settings.sandboxesTimeLeftMinutes, mapOf("minutes" to m))
            }
            return listOfNotNull(started, left).joinToString(" · ")
        }
        if (!row.isEphemeral && row.state == "STOPPED" && row.purgeAt != null) {
            val at = parseInstant(row.purgeAt) ?: return null
            return l10n.t(Settings.sandboxesDiskKeptUntil, mapOf("date" to formatDay(at, zone, l10n)))
        }
        return null
    }

    /** "12:40" on the reader's today, "Dec 16, 21:05" on another day of this year, "Oct 15, 2025, 10:02" before it. */
    private fun whenAt(at: Instant, now: Instant, zone: ZoneId, l10n: OrbitL10n): String {
        val day = at.atZone(zone)
        val today = now.atZone(zone)
        if (day.toLocalDate() == today.toLocalDate()) return CLOCK.format(day)
        if (l10n.language == UiLanguage.EN) {
            return (if (day.year == today.year) DAY_CLOCK else DAY_YEAR_CLOCK).format(day)
        }
        return "${formatDay(at, zone, l10n)}, ${CLOCK.format(day)}"
    }

    private val STARTING_STATES = setOf("RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING")

    /**
     * When a sandbox ran, as the first cell of its History row's strip (web `runWhen`,
     * docs/mocks/sandbox-run-start-native/history-rows.png): Started 12:40 when its latest run started (Started Dec 16,
     * 22:40 on another day), whether it runs, has stopped or is deleted; Since 14:03 while it starts, Made 11:30 for one
     * that never ran. Null while it waits for room or stops, and from an apiserver that sends no times.
     */
    fun runWhen(row: AccountSandbox, now: Instant, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): Pair<String, String>? {
        if (row.state == "RUNNING" || row.state == "SEEDING") {
            return row.runStartedAt?.let(::parseInstant)?.let { l10n.t(Settings.sandboxesWhenStarted) to whenAt(it, now, zone, l10n) }
        }
        if (row.state in STARTING_STATES) return row.requestedAt?.let(::parseInstant)?.let { l10n.t(Settings.sandboxesWhenSince) to whenAt(it, now, zone, l10n) }
        if (row.state !in setOf("STOPPED", "CANCELLED", "FAILED", "PURGED")) return null
        val start = row.runStartedAt?.let(::parseInstant)
            ?: return if (row.requestedAt == null) null else parseInstant(row.createdAt)?.let { l10n.t(Settings.sandboxesWhenMade) to whenAt(it, now, zone, l10n) }
        return l10n.t(Settings.sandboxesWhenStarted) to whenAt(start, now, zone, l10n)
    }

    /**
     * What a sandbox holds, on its History row's strip (web `historyResources`): the cores and memory it asked for, and
     * its disk ("5.8 / 40 GB" with a meter once measured, its size alone before that or once deleted). Android and
     * Windows keep no disk: the row leaves its Disk cell empty (`row.isEphemeral`).
     */
    fun historyResources(row: AccountSandbox, l10n: OrbitL10n = en): SandboxResourceStrip {
        val strip = sandboxResourceStrip(row, l10n)
        return if (row.deleted) strip.copy(diskDetail = "${row.diskGiB} GB", diskPercent = null, diskWarn = false) else strip
    }

    fun queuedLine(row: AccountSandbox, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String {
        val time = row.queuedAt?.let { clock(it, zone) }
        return time?.let { l10n.t(Settings.sandboxesQueuedWaitingSince, mapOf("time" to it)) }
            ?: l10n.t(Settings.sandboxesQueuedWaiting)
    }

    fun queuedPlaceLine(row: AccountSandbox, l10n: OrbitL10n = en): String =
        row.queuePosition?.let { l10n.t(Settings.sandboxesQueuedPosition, mapOf("pos" to it)) }
            ?: l10n.t(Settings.sandboxesStateQueued)

    fun deletedLine(row: AccountSandbox, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? {
        if (!row.deleted) return null
        val date = row.purgedAt?.let(::parseInstant)?.let { formatDay(it, zone, l10n) }
        if (row.isEphemeral) {
            val label = stateLine(row, l10n)
            return date?.let { l10n.t(Settings.sandboxesDeletedOn, mapOf("label" to label, "date" to it)) } ?: label
        }
        val reason = row.purgeReason?.let { purgeWord(it, l10n) }
        return when {
            date != null && reason != null -> l10n.t(Settings.sandboxesDeletedOnReason, mapOf("date" to date, "reason" to reason))
            date != null -> l10n.t(Settings.sandboxesDeletedOn, mapOf("label" to l10n.t(Settings.sandboxesStateDeleted), "date" to date))
            reason != null -> l10n.t(Settings.sandboxesDeletedReason, mapOf("reason" to reason))
            else -> l10n.t(Settings.sandboxesStateDeleted)
        }
    }

    fun failureLine(row: AccountSandbox, l10n: OrbitL10n = en): String {
        val clean = failureReason(row.failure ?: row.seedFailure, row.kind)
            ?: return l10n.t(Settings.sandboxesStateFailed)
        return l10n.t(Settings.sandboxesFailedReason, mapOf("reason" to clean))
    }

    /** A failure without the state it failed in, nor a macOS one's reason code after it (web `failureReason`). */
    internal fun failureReason(raw: String?, kind: String?): String? =
        raw.orEmpty().replace(Regex(if (kind == "MACOS") "^(?:[A-Z_]+: )+" else "^[A-Z_]+: "), "").trim()
            .removeSuffix(".").ifEmpty { null }

    fun historyTime(iso: String, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String =
        parseInstant(iso)?.let {
            if (l10n.language == UiLanguage.EN) HISTORY_TIME.format(it.atZone(zone))
            else "${formatDay(it, zone, l10n)} ${CLOCK.format(it.atZone(zone))}"
        } ?: iso

    fun waitLine(ms: Int, l10n: OrbitL10n = en): String {
        val total = max(0, (ms / 1000.0).roundToInt())
        val minutes = total / 60
        val seconds = total % 60
        if (minutes == 0) return l10n.t(Settings.sandboxesWaitSec, mapOf("seconds" to seconds))
        if (minutes >= 60) {
            val rest = minutes % 60
            val hours = minutes / 60
            return if (rest == 0) l10n.t(Settings.sandboxesWaitHours, mapOf("hours" to hours))
            else l10n.t(Settings.sandboxesWaitHoursMin, mapOf("hours" to hours, "minutes" to rest))
        }
        return if (seconds == 0) l10n.t(Settings.sandboxesWaitMin, mapOf("minutes" to minutes))
        else l10n.t(Settings.sandboxesWaitMinSec, mapOf("minutes" to minutes, "seconds" to seconds))
    }

    fun historyLine(event: SandboxEvent, l10n: OrbitL10n = en): String = when (event.kind) {
        "CREATED" -> l10n.t(Settings.sandboxesHistoryCreated)
        "WOKEN" -> l10n.t(Settings.sandboxesHistoryWoken)
        "STOPPED" -> event.stopReason?.let { "${l10n.t(Settings.sandboxesStateStopped)}: ${stopWord(it, l10n)}" }
            ?: l10n.t(Settings.sandboxesStateStopped)
        "FAILED" -> event.detail?.takeIf { it.isNotEmpty() }?.let { l10n.t(Settings.sandboxesFailedReason, mapOf("reason" to it)) }
            ?: l10n.t(Settings.sandboxesStateFailed)
        "PURGED" -> event.purgeReason?.let { l10n.t(Settings.sandboxesDeletedReason, mapOf("reason" to purgeWord(it, l10n))) }
            ?: l10n.t(Settings.sandboxesStateDeleted)
        "QUEUED" -> l10n.t(Settings.sandboxesHistoryQueuedForRoom)
        "QUEUE_ENDED" -> {
            val wait = event.waitedMs?.let { waitLine(it, l10n) }
            when (event.queueOutcome) {
                "STARTED" -> wait?.let { l10n.t(Settings.sandboxesHistoryQueueStartedAfter, mapOf("wait" to it)) }
                    ?: l10n.t(Settings.sandboxesHistoryQueueStarted)
                "TIMED_OUT" -> wait?.let { l10n.t(Settings.sandboxesHistoryQueueTimedOutAfter, mapOf("wait" to it)) }
                    ?: l10n.t(Settings.sandboxesHistoryQueueTimedOut)
                "CANCELLED" -> l10n.t(Settings.sandboxesHistoryQueueCancelled)
                "CANNOT_FIT" -> l10n.t(Settings.sandboxesHistoryQueueCannotFit)
                else -> l10n.t(Settings.sandboxesHistoryQueueLeft)
            }
        }
        else -> event.kind
    }

    /** "1.67 core-hours", "1 core-hour", "0 core-hours": at most two decimals. */
    fun coreHoursLine(coreHours: Double, l10n: OrbitL10n = en): String {
        val rounded = round(coreHours * 100.0) / 100.0
        val num = formatNumber(rounded, maxDecimals = 2)
        return l10n.t(if (rounded == 1.0) Settings.sandboxesCoreHoursSingle else Settings.sandboxesCoreHoursPlural, mapOf("num" to num))
    }

    fun coreHoursNumber(coreHours: Double): String {
        val rounded = round(coreHours * 100.0) / 100.0
        return formatNumber(rounded, maxDecimals = 2)
    }

    fun runningNowLine(count: Int, cores: Double, queued: Int = 0, l10n: OrbitL10n = en): String {
        val n = formatNumber(cores, maxDecimals = 1)
        val running = if (count == 0) {
            l10n.t(Settings.sandboxesNothingRunning)
        } else {
            l10n.t(
                if (cores == 1.0) Settings.sandboxesRunningNowSingleCore else Settings.sandboxesRunningNowMultiCore,
                mapOf("count" to count, "cores" to n),
            )
        }
        return if (queued > 0) l10n.t(Settings.sandboxesRunningNowQueued, mapOf("running" to running, "queued" to queued)) else running
    }

    /** A sandbox's requested size on a starting/waking row: "2 cores · 8 GB · 20 GB disk". */
    fun sandboxSizeLine(row: AccountSandbox, l10n: OrbitL10n = en): String {
        val cores = row.cpuMillis / 1000.0
        val memGB = row.memoryMiB / 1024.0
        val coreText = l10n.t(
            if (cores == 1.0) Settings.sandboxesCoreSingle else Settings.sandboxesCorePlural,
            mapOf("num" to formatOneDecimal(cores)),
        )
        val parts = mutableListOf(coreText, "${formatOneDecimal(memGB)} GB")
        if (!row.isEphemeral) parts += l10n.t(Settings.sandboxesDiskSize, mapOf("gb" to row.diskGiB))
        return parts.joinToString(" · ")
    }

    /** A sandbox's requested CPU and memory, for a line that states its disk apart: "2 cores · 8 GB memory" (web `sandboxComputeLine`). */
    fun sandboxComputeLine(cpuMillis: Int, memoryMiB: Int, l10n: OrbitL10n = en): String {
        val cores = cpuMillis / 1000.0
        return listOf(
            l10n.t(if (cores == 1.0) Settings.sandboxesCoreSingle else Settings.sandboxesCorePlural, mapOf("num" to formatOneDecimal(cores))),
            l10n.t(Settings.sandboxesMemorySize, mapOf("gb" to formatOneDecimal(memoryMiB / 1024.0))),
        ).joinToString(" · ")
    }

    /** Requested CPU/memory and disk reading for a running/seeding sandbox row (web `sandboxResourceStrip`). */
    fun sandboxResourceStrip(row: AccountSandbox, l10n: OrbitL10n = en): SandboxResourceStrip {
        val cores = row.cpuMillis / 1000.0
        val memGB = row.memoryMiB / 1024.0
        val diskTotalBytes = row.diskGiB * GIB
        val diskUsed = row.diskUsedBytes?.toDoubleOrNull()?.takeIf { it.isFinite() }
        val diskPercent = if (diskUsed != null && diskTotalBytes > 0.0) {
            min(100, max(0, ((diskUsed / diskTotalBytes) * 100.0).roundToInt()))
        } else null
        return SandboxResourceStrip(
            cpu = l10n.t(
                if (cores == 1.0) Settings.sandboxesCoreSingle else Settings.sandboxesCorePlural,
                mapOf("num" to formatOneDecimal(cores)),
            ),
            memory = "${formatOneDecimal(memGB)} GB",
            diskDetail = if (diskPercent != null && diskUsed != null) {
                "${formatOneDecimal(diskUsed / GIB)} / ${row.diskGiB} GB"
            } else {
                "${row.diskGiB} GB"
            },
            diskPercent = diskPercent,
            diskWarn = diskPercent != null && diskPercent >= RESOURCE_WARN_PERCENT,
        )
    }

    data class ConfirmQuestion(val title: String, val description: String)

    /** The question the switch asks before it turns sandboxes off: how many stop, and what is kept (web `turnOffQuestion`). */
    fun turnOffQuestion(running: Int, android: Int = 0, windows: Int = 0, macos: Int = 0, l10n: OrbitL10n = en): ConfirmQuestion {
        val discarded = android + windows + macos
        val machinesLine = when {
            windows > 0 && macos > 0 -> l10n.t(Settings.sandboxesTurnOffWindowsAndMacosDiscarded)
            windows > 0 -> l10n.t(Settings.sandboxesTurnOffWindowsDiscarded)
            macos > 0 -> l10n.t(Settings.sandboxesTurnOffMacosDiscarded)
            else -> null
        }
        val stops = when {
            discarded > 0 -> listOfNotNull(
                l10n.t(Settings.sandboxesTurnOffWillStop, mapOf("count" to running)),
                l10n.t(Settings.sandboxesTurnOffAndroidDiscarded).takeIf { android > 0 },
                machinesLine,
                l10n.t(Settings.sandboxesTurnOffLinuxKept).takeIf { running > discarded },
            ).joinToString(" ")
            running == 0 -> l10n.t(Settings.sandboxesTurnOffNoRunning)
            running == 1 -> l10n.t(Settings.sandboxesTurnOffOneRunning)
            else -> l10n.t(Settings.sandboxesTurnOffManyRunning, mapOf("count" to running))
        }
        return ConfirmQuestion(
            title = l10n.t(Settings.sandboxesTurnOffTitle),
            description = l10n.t(
                if (discarded > 0) Settings.sandboxesTurnOffAgentsCannotWakeLinux else Settings.sandboxesTurnOffAgentsCannot,
                mapOf("stops" to stops),
            ),
        )
    }

    fun deleteQuestion(row: AccountSandbox, l10n: OrbitL10n = en): ConfirmQuestion {
        val image = imageName(row.imageRef)
        val used = if (row.diskUsedBytes == null) {
            l10n.t(Settings.sandboxesDeleteDiskSize, mapOf("gb" to row.diskGiB))
        } else {
            l10n.t(Settings.sandboxesDeleteDiskUsed, mapOf("disk" to diskLine(row, l10n)))
        }
        return ConfirmQuestion(
            title = l10n.t(Settings.sandboxesDeleteTitle, mapOf("image" to image)),
            description = l10n.t(Settings.sandboxesDeleteDesc, mapOf("used" to used)),
        )
    }

    // MARK: - Chart math

    fun chartTop(largest: Double): Double {
        if (largest <= 0.0) return 1.0
        val k = 10.0.pow(floor(log10(largest)))
        val steps = doubleArrayOf(1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0)
        return steps.map { it * k }.firstOrNull { it >= largest * (1.0 - 1e-9) } ?: (10.0 * k)
    }

    fun chartNumber(value: Double): String {
        val text = when {
            value >= 10.0 -> value.roundToInt().toString()
            value >= 1.0 -> String.format(Locale.US, "%.1f", value)
            else -> String.format(Locale.US, "%.2f", value)
        }
        return if (text.contains('.')) text.replace(Regex("\\.?0+$"), "").ifEmpty { "0" } else text
    }

    fun monthLabel(month: String, l10n: OrbitL10n = en): String {
        val ym = parseYearMonth(month) ?: return month
        val locale = Locale.forLanguageTag(l10n.language.tag)
        val pattern = if (l10n.language == UiLanguage.EN) "MMMM yyyy" else "yyyy-MM"
        return DateTimeFormatter.ofPattern(pattern, locale).format(ym.atDay(1).atStartOfDay(ZoneOffset.UTC))
    }

    fun dayLabel(month: String, day: Int, l10n: OrbitL10n = en): String {
        val ym = parseYearMonth(month) ?: return "$month-$day"
        if (l10n.language == UiLanguage.EN) {
            return "${MONTH_SHORT.format(ym.atDay(1).atStartOfDay(ZoneOffset.UTC))} $day"
        }
        val instant = ym.atDay(day).atStartOfDay(ZoneOffset.UTC).toInstant()
        return l10n.formatDate(Date.from(instant), TimeZone.getTimeZone("UTC"))
    }

    fun daysInMonth(month: String): Int = parseYearMonth(month)?.lengthOfMonth() ?: 30

    /** Shift a UTC calendar month `YYYY-MM` by [delta] months (negative for earlier, positive for later). */
    fun shiftMonth(month: String, delta: Int): String {
        val ym = parseYearMonth(month) ?: return month
        val next = ym.plusMonths(delta.toLong())
        return String.format(Locale.US, "%04d-%02d", next.year, next.monthValue)
    }

    /** The day of the month `iso` falls on in `zone`: the zone the usage was asked for in. */
    fun dayOfMonth(iso: String, zone: ZoneId = ZoneId.systemDefault()): Int =
        (parseInstant(iso) ?: Instant.now()).atZone(zone).dayOfMonth

    fun monthDays(usage: SandboxUsage, month: String): List<SandboxDayUsage> =
        usage.months.firstOrNull { it.month == month }?.days
            ?: usage.days.orEmpty().filter { it.day.startsWith(month) }

    // MARK: - JSON decoding

    fun decodeSandbox(row: JsonObject): AccountSandbox = AccountSandbox(
        id = row.str("id").orEmpty(),
        state = row.str("state").orEmpty(),
        runsForSessionId = row.str("runsForSessionId"),
        runsForSessionTitle = row.str("runsForSessionTitle"),
        createdAt = row.str("createdAt").orEmpty(),
        purpose = row.str("purpose"),
        imageRef = row.str("imageRef").orEmpty(),
        imageDigest = row.str("imageDigest"),
        cpuMillis = row.int("cpuMillis") ?: 2000,
        memoryMiB = row.int("memoryMiB") ?: 4096,
        diskGiB = row.int("diskGiB") ?: 10,
        diskUsedBytes = row.str("diskUsedBytes"),
        stopReason = row.str("stopReason"),
        stopsAt = row.str("stopsAt"),
        purgeAt = row.str("purgeAt"),
        purgedAt = row.str("purgedAt"),
        purgeReason = row.str("purgeReason"),
        failure = row.str("failure"),
        seedFailure = row.str("seedFailure"),
        queuePosition = row.int("queuePosition"),
        queuedAt = row.str("queuedAt"),
        queueEndsAt = row.str("queueEndsAt"),
        runStartedAt = row.str("runStartedAt"),
        stoppedAt = row.str("stoppedAt"),
        requestedAt = row.str("requestedAt"),
        kind = row.str("kind"),
        profile = row.str("profile"),
    )

    fun decodeSandboxes(element: JsonElement): List<AccountSandbox> =
        (element as? JsonArray)?.filterIsInstance<JsonObject>()?.map(::decodeSandbox).orEmpty()

    /** One type's page. An older apiserver ignores `kind` and answers with every sandbox, so an answer that does not name
     *  the type back is refused rather than shown as that type's. */
    fun decodeTypePage(element: JsonElement, os: SandboxOs): AccountSandboxPage {
        val obj = element as? JsonObject
        check(obj?.str("kind") == os.name) { "This server cannot list one type of sandbox." }
        return AccountSandboxPage(decodeSandboxes(obj!!["items"] ?: JsonArray(emptyList())), obj.str("nextCursor"), obj.int("total") ?: 0)
    }

    fun decodeEvent(row: JsonObject): SandboxEvent = SandboxEvent(
        id = row.str("id").orEmpty(),
        kind = row.str("kind").orEmpty(),
        at = row.str("at").orEmpty(),
        stopReason = row.str("stopReason"),
        purgeReason = row.str("purgeReason"),
        detail = row.str("detail"),
        queueOutcome = row.str("queueOutcome"),
        waitedMs = row.int("waitedMs"),
    )

    fun decodeHistory(element: JsonElement): List<SandboxEvent> =
        (element as? JsonArray)?.filterIsInstance<JsonObject>()?.map(::decodeEvent).orEmpty()

    private fun decodeShare(row: JsonObject): SandboxShare = SandboxShare(
        sandboxId = row.str("sandboxId").orEmpty(),
        purpose = row.str("purpose"),
        imageRef = row.str("imageRef").orEmpty(),
        coreHours = row.dbl("coreHours") ?: 0.0,
    )

    private fun decodeDays(element: JsonElement?): List<SandboxDayUsage>? =
        (element as? JsonArray)?.filterIsInstance<JsonObject>()?.map { d ->
            SandboxDayUsage(
                day = d.str("day").orEmpty(),
                coreHours = d.dbl("coreHours") ?: 0.0,
                sandboxes = d.int("sandboxes") ?: 0,
            )
        }

    private fun decodeMonths(element: JsonElement?): List<SandboxMonthUsage> =
        (element as? JsonArray)?.filterIsInstance<JsonObject>()?.map { m ->
            SandboxMonthUsage(
                month = m.str("month").orEmpty(),
                coreHours = m.dbl("coreHours") ?: 0.0,
                sandboxes = (m["sandboxes"] as? JsonArray)?.filterIsInstance<JsonObject>()?.map(::decodeShare).orEmpty(),
                days = decodeDays(m["days"]),
            )
        }.orEmpty()

    fun decodeUsage(element: JsonElement): SandboxUsage {
        val obj = element as? JsonObject ?: return SandboxUsage(asOf = "")
        val months = decodeMonths(obj["months"])
        val sandboxes = (obj["sandboxes"] as? JsonArray)?.filterIsInstance<JsonObject>()?.map(::decodeShare).orEmpty()
        val days = decodeDays(obj["days"])
        return SandboxUsage(asOf = obj.str("asOf").orEmpty(), months = months, sandboxes = sandboxes, days = days,
            kinds = (obj["kinds"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
            byKind = (obj["byKind"] as? JsonObject)?.mapValues { decodeMonths(it.value) })
    }

    // MARK: - Helpers & lookup tables

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.int(key: String): Int? =
        (this[key] as? JsonPrimitive)?.intOrNull

    private fun JsonObject.dbl(key: String): Double? =
        (this[key] as? JsonPrimitive)?.doubleOrNull

    internal fun parseInstant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

    private fun parseYearMonth(month: String): YearMonth? = runCatching { YearMonth.parse(month) }.getOrNull()

    private fun formatOneDecimal(value: Double): String {
        val rounded = round(value * 10.0) / 10.0
        return if (abs(rounded - rounded.toLong().toDouble()) < 1e-9) {
            rounded.toLong().toString()
        } else {
            String.format(Locale.US, "%.1f", rounded)
        }
    }

    private fun formatNumber(value: Double, maxDecimals: Int): String {
        val factor = 10.0.pow(maxDecimals.toDouble())
        val rounded = round(value * factor) / factor
        if (abs(rounded - rounded.toLong().toDouble()) < 1e-9) return rounded.toLong().toString()
        val formatted = String.format(Locale.US, "%.${maxDecimals}f", rounded)
        return formatted.trimEnd('0').trimEnd('.')
    }

    private const val GIB = 1_073_741_824.0
    private const val MIB = 1_048_576.0
    private const val RESOURCE_WARN_PERCENT = 90

    private val enLocale: Locale = Locale.forLanguageTag("en")
    private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy", enLocale)
    private val MONTH_DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d", enLocale)
    private val CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", enLocale)
    private val DAY_CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, HH:mm", enLocale)
    private val DAY_YEAR_CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy, HH:mm", enLocale)
    private val HISTORY_TIME: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy, h:mm a", enLocale)
    private val MONTH_FULL: DateTimeFormatter = DateTimeFormatter.ofPattern("MMMM yyyy", enLocale)
    private val MONTH_SHORT: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM", enLocale)

    private fun formatDay(at: Instant, zone: ZoneId, l10n: OrbitL10n): String =
        if (l10n.language == UiLanguage.EN) DAY.format(at.atZone(zone))
        else l10n.formatDate(Date.from(at), TimeZone.getTimeZone(zone))

    private fun formatShortDay(at: Instant, zone: ZoneId, l10n: OrbitL10n): String =
        if (l10n.language == UiLanguage.EN) MONTH_DAY.format(at.atZone(zone))
        else l10n.formatDate(Date.from(at), TimeZone.getTimeZone(zone))

    private val STATE_KEYS = mapOf(
        "RESOLVING" to Settings.sandboxesStateStarting,
        "PROVISIONING" to Settings.sandboxesStateStarting,
        "UNPACKING" to Settings.sandboxesStateStarting,
        "STARTING" to Settings.sandboxesStateStarting,
        "SEEDING" to Settings.sandboxesStateSeeding,
        "RUNNING" to Settings.sandboxesStateRunning,
        "STOPPING" to Settings.sandboxesStateStopping,
        "STOPPED" to Settings.sandboxesStateStopped,
        "CANCELLED" to Settings.sandboxesStateCancelled,
        "WAKING" to Settings.sandboxesStateWaking,
        "FAILED" to Settings.sandboxesStateFailed,
        "PURGED" to Settings.sandboxesStateDeleted,
        "QUEUED" to Settings.sandboxesStateQueued,
    )

    private val STOP_KEYS = mapOf(
        "AGENT" to Settings.sandboxesStopReasonAgent,
        "OWNER" to Settings.sandboxesStopReasonOwner,
        "ADMIN" to Settings.sandboxesStopReasonAdmin,
        "SESSION_ENDED" to Settings.sandboxesStopReasonSessionEnded,
        "TTL" to Settings.sandboxesStopReasonTtl,
        "IDLE" to Settings.sandboxesStopReasonIdle,
        "ACCOUNT_DISABLED" to Settings.sandboxesStopReasonAccountDisabled,
        "SWITCHED_OFF" to Settings.sandboxesStopReasonSwitchedOff,
        "LOST" to Settings.sandboxesStopReasonLost,
        "OUT_OF_MEMORY" to Settings.sandboxesStopReasonOom,
        "NETWORK_UNCONFINED" to Settings.sandboxesStopReasonNetwork,
        "NO_CAPACITY" to Settings.sandboxesStopReasonNoCapacity,
        "TURNED_OFF_IN_SETTINGS" to Settings.sandboxesStopReasonSettings,
        "PLAN_LIMIT" to Settings.sandboxesStopReasonPlanLimit,
        "PLAN_NOT_STARTED" to Settings.sandboxesStopReasonPlanNotStarted,
    )

    private val PURGE_KEYS = mapOf(
        "OWNER" to Settings.sandboxesPurgeReasonOwner,
        "AGENT" to Settings.sandboxesPurgeReasonAgent,
        "ADMIN" to Settings.sandboxesPurgeReasonAdmin,
        "EXPIRED" to Settings.sandboxesPurgeReasonExpired,
        "ACCOUNT_DELETED" to Settings.sandboxesPurgeReasonAccountDeleted,
        "RECYCLED" to Settings.sandboxesPurgeReasonRecycled,
        "FAILED_STALE" to Settings.sandboxesPurgeReasonFailedStale,
        "DISK_LOST" to Settings.sandboxesPurgeReasonDiskLost,
    )

    private fun stateWord(state: String, l10n: OrbitL10n): String = STATE_KEYS[state]?.let(l10n::t) ?: state
    internal fun stopWord(reason: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = STOP_KEYS[reason]?.let(l10n::t) ?: reason
    private fun purgeWord(reason: String, l10n: OrbitL10n): String = PURGE_KEYS[reason]?.let(l10n::t) ?: reason
}
