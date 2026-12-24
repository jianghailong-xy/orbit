package io.orbitd.android.core.cards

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
import java.util.Locale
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
)

/** A type of sandbox, and what it is for in a few words (web `SANDBOX_OS`, docs/mocks/sandbox-os-label). */
enum class SandboxOs(val title: String, val use: String) {
    LINUX("Linux", "Any container image"),
    WINDOWS("Windows", "Installers and apps"),
    ANDROID("Android", "Phone or tablet"),
    MACOS("macOS", "Swift builds and tests");

    companion object {
        /** A payload from before kinds is Linux; null for a kind this build does not know. */
        fun of(kind: String?): SandboxOs? = if (kind == null) LINUX else entries.firstOrNull { it.name == kind }

        /** "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev" (web `machineLabel`). */
        internal fun label(kind: String?, detail: String?): String = listOfNotNull(of(kind)?.title, detail).joinToString(" · ")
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
    // MARK: - Copy

    const val SANDBOX_TYPES_HEADER = "Sandbox types"

    const val TITLE = "Sandboxes"
    const val PAGE_DESCRIPTION =
        "Orbit Cloud sandboxes your agents create for checks that need root, another OS or a service."
    const val ENABLE_TITLE = "Enable sandboxes"
    const val ENABLE_DESCRIPTION =
        "Agents can create Orbit Cloud sandboxes and wake stopped Linux sandboxes for this account. Turning this off stops every running sandbox. Linux disks are kept for 30 days. Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs."
    const val THIS_MONTH_FALLBACK = "This month"
    const val CORE_HOURS_UNIT = "core-hours"
    const val BY_DAY_TITLE = "By day"
    const val HERO_NOTE =
        "A core-hour is one CPU core a sandbox asked for, for one hour it ran. Stopped sandboxes add nothing. Days and months in your time zone."
    const val RUNNING_AND_PENDING_HEADER = "Running and pending"
    const val EMPTY_RUNNING = "No sandbox is running or starting."
    const val LOADING = "Loading…"
    const val PREVIOUS_MONTH = "Previous month"
    const val NEXT_MONTH = "Next month"
    const val HISTORY_HEADER = "History"
    const val ALL_SANDBOXES_LABEL = "All sandboxes"
    const val EMPTY_HISTORY = "No sandbox yet. An agent creates one when a check needs it."
    const val STOP_BUTTON = "Stop"
    const val STOP_TITLE = "Stop this sandbox?"
    const val STOP_DESCRIPTION =
        "It stops adding core-hours. Its disk is kept for 30 days, and it can be woken with everything as it was."
    const val ANDROID_STOP_COPY = "The Android device and its data are discarded. It cannot be woken."
    const val WINDOWS_STOP_COPY = "Stopping this Windows sandbox deletes its files and installed programs."
    const val MACOS_STOP_COPY = "Stopping this macOS sandbox deletes its files and installed programs."
    const val STOP_CONFIRM = "Stop"
    const val TURN_OFF_CONFIRM = "Turn off"
    const val HISTORY_BUTTON = "History"
    const val HIDE_HISTORY_BUTTON = "Hide history"
    const val HISTORY_LOAD_FAILED = "Couldn't load the history. Close and open it to try again."
    const val STOP_WAITING = "Stop waiting"
    const val DELETE_MENU = "Delete…"
    const val DELETE_CONFIRM = "Delete"
    const val CANCEL = "Cancel"
    const val FOR_YOUR_OWN_TERMINAL = "for your own terminal"
    const val UNTITLED_CONVERSATION = "Untitled conversation"
    const val A_SANDBOX = "A sandbox"
    const val COULD_NOT_LOAD = "Couldn't load sandboxes."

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

    /** Running and on their way first, then stopped and cancelled, then failed, deleted last; newest first within each. */
    fun groupRank(state: String): Int = when (state) {
        "PURGED" -> 3
        "FAILED" -> 2
        "STOPPED", "CANCELLED" -> 1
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
    fun homeRowValue(enabled: Boolean, rows: List<AccountSandbox>?): HomeRowValue? {
        if (!enabled) return HomeRowValue("Off", false)
        if (rows == null) return null
        val running = rows.count { it.state in meteredStates || (groupRank(it.state) == 0 && it.state != "QUEUED" && it.state != "STOPPING") }
        val queued = rows.count { it.state == "QUEUED" }
        return when {
            running > 0 && queued > 0 -> HomeRowValue("$running running · $queued queued", true)
            running > 0 -> HomeRowValue("$running running", true)
            queued > 0 -> HomeRowValue("$queued queued", true)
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

    fun machineLabel(row: AccountSandbox): String = SandboxOs.label(row.kind, machineDetail(row))

    /** What Stop's question in Settings says it does (web `BillRow`). */
    fun stopDescription(row: AccountSandbox): String = when (row.kind) {
        "WINDOWS" -> "It stops adding core-hours. $WINDOWS_STOP_COPY"
        "MACOS" -> "It stops adding core-hours. $MACOS_STOP_COPY"
        "ANDROID" -> "It stops adding core-hours. $ANDROID_STOP_COPY"
        else -> STOP_DESCRIPTION
    }

    fun billName(row: AccountSandbox, zone: ZoneId = ZoneId.systemDefault()): String {
        purposeLine(row)?.let { return it }
        val day = parseInstant(row.createdAt)?.let { MONTH_DAY.format(it.atZone(zone)) }.orEmpty()
        return "${machineLabel(row)}, made $day"
    }

    fun diskLine(row: AccountSandbox): String {
        val total = "${row.diskGiB} GB"
        val bytes = row.diskUsedBytes?.toDoubleOrNull() ?: return "$total disk"
        val gib = bytes / GIB
        val size = if (gib >= 1.0) {
            "${formatOneDecimal(gib)} GB"
        } else {
            "${max(1, (bytes / MIB).roundToInt())} MB"
        }
        return "$size of $total"
    }

    /** The disk as Settings says it; null for an Android, Windows or macOS machine, which keeps none. */
    fun accountDiskLine(row: AccountSandbox): String? = when {
        row.isEphemeral -> null
        row.deleted -> "${row.diskGiB} GB disk"
        else -> diskLine(row)
    }

    fun stateLine(row: AccountSandbox): String {
        if (row.isAndroid && row.state == "PURGED") {
            return row.stopReason?.let { "Stopped: ${STOP_WORDS[it] ?: it} · Device discarded" } ?: "Device discarded"
        }
        if ((row.isWindows || row.isMacos) && row.state == "PURGED") {
            return row.stopReason?.let { "Stopped: ${STOP_WORDS[it] ?: it} · Files deleted" } ?: "Stopped · Files deleted"
        }
        // A reset of an Android, Windows or macOS machine is a stop with no reason, back to RUNNING with its time kept
        // (docs/windows-sandbox-design.md §D2).
        if (row.isEphemeral && row.state == "STOPPING" && row.stopReason == null) return "Resetting"
        val word = STATE_WORDS[row.state] ?: row.state
        if ((row.state == "STOPPED" || row.state == "CANCELLED") && row.stopReason != null) {
            return "$word: ${STOP_WORDS[row.stopReason] ?: row.stopReason}"
        }
        return word
    }

    private fun clock(iso: String, zone: ZoneId = ZoneId.systemDefault()): String? =
        parseInstant(iso)?.let { CLOCK.format(it.atZone(zone)) }

    fun timeLine(row: AccountSandbox, now: Instant, zone: ZoneId = ZoneId.systemDefault(), withStart: Boolean = true): String? {
        if (row.state == "QUEUED") {
            return listOfNotNull(
                "Waiting for room",
                row.queuePosition?.let { "position $it" },
                row.queuedAt?.let { clock(it, zone) }?.let { "since $it" },
            ).joinToString(" · ")
        }
        if (row.state == "RUNNING" && row.stopsAt != null) {
            val at = parseInstant(row.stopsAt) ?: return null
            val started = if (withStart) row.runStartedAt?.let { clock(it, zone) }?.let { "started $it" } else null
            val minutes = max(0, ceil((at.toEpochMilli() - now.toEpochMilli()) / 60_000.0).toInt())
            val h = minutes / 60
            val m = minutes % 60
            val left = when {
                minutes < 1 -> if (started == null) "Stops now" else "stops now"
                h > 0 -> "${h}h ${m}m left"
                else -> "${m}m left"
            }
            return listOfNotNull(started, left).joinToString(" · ")
        }
        if (!row.isEphemeral && row.state == "STOPPED" && row.purgeAt != null) {
            val at = parseInstant(row.purgeAt) ?: return null
            return "Disk kept until ${DAY.format(at.atZone(zone))}"
        }
        return null
    }

    /** "12:40" on the reader's today, "Dec 16, 21:05" on another day of this year, "Oct 15, 2025, 10:02" before it. */
    private fun whenAt(at: Instant, now: Instant, zone: ZoneId): String {
        val day = at.atZone(zone)
        val today = now.atZone(zone)
        if (day.toLocalDate() == today.toLocalDate()) return CLOCK.format(day)
        return (if (day.year == today.year) DAY_CLOCK else DAY_YEAR_CLOCK).format(day)
    }

    private val STARTING_STATES = setOf("RESOLVING", "PROVISIONING", "UNPACKING", "STARTING", "WAKING")

    /**
     * When a sandbox ran, as the first cell of its History row's strip (web `runWhen`,
     * docs/mocks/sandbox-run-start-native/history-rows.png): Started 12:40 when its latest run started (Started Dec 16,
     * 22:40 on another day), whether it runs, has stopped or is deleted; Since 14:03 while it starts, Made 11:30 for one
     * that never ran. Null while it waits for room or stops, and from an apiserver that sends no times.
     */
    fun runWhen(row: AccountSandbox, now: Instant, zone: ZoneId = ZoneId.systemDefault()): Pair<String, String>? {
        if (row.state == "RUNNING" || row.state == "SEEDING") {
            return row.runStartedAt?.let(::parseInstant)?.let { "Started" to whenAt(it, now, zone) }
        }
        if (row.state in STARTING_STATES) return row.requestedAt?.let(::parseInstant)?.let { "Since" to whenAt(it, now, zone) }
        if (row.state !in setOf("STOPPED", "CANCELLED", "FAILED", "PURGED")) return null
        val start = row.runStartedAt?.let(::parseInstant)
            ?: return if (row.requestedAt == null) null else parseInstant(row.createdAt)?.let { "Made" to whenAt(it, now, zone) }
        return "Started" to whenAt(start, now, zone)
    }

    /**
     * What a sandbox holds, on its History row's strip (web `historyResources`): the cores and memory it asked for, and
     * its disk ("5.8 / 40 GB" with a meter once measured, its size alone before that or once deleted). Android and
     * Windows keep no disk: the row leaves its Disk cell empty (`row.isEphemeral`).
     */
    fun historyResources(row: AccountSandbox): SandboxResourceStrip {
        val strip = sandboxResourceStrip(row)
        return if (row.deleted) strip.copy(diskDetail = "${row.diskGiB} GB", diskPercent = null, diskWarn = false) else strip
    }

    fun queuedLine(row: AccountSandbox, zone: ZoneId = ZoneId.systemDefault()): String {
        val since = row.queuedAt?.let { clock(it, zone) }?.let { " since $it" }.orEmpty()
        return "Queued: waiting for room$since"
    }

    fun queuedPlaceLine(row: AccountSandbox): String =
        row.queuePosition?.let { "Queued · position $it" } ?: "Queued"

    fun deletedLine(row: AccountSandbox, zone: ZoneId = ZoneId.systemDefault()): String? {
        if (!row.deleted) return null
        val on = row.purgedAt?.let(::parseInstant)?.let { " on ${DAY.format(it.atZone(zone))}" }.orEmpty()
        if (row.isEphemeral) return "${stateLine(row)}$on"
        val reason = row.purgeReason?.let { ": ${PURGE_WORDS[it] ?: it}" }.orEmpty()
        return "Deleted$on$reason"
    }

    fun failureLine(row: AccountSandbox): String {
        return failureReason(row.failure ?: row.seedFailure, row.kind)?.let { "Failed: $it" } ?: "Failed"
    }

    /** A failure without the state it failed in, nor a macOS one's reason code after it (web `failureReason`). */
    internal fun failureReason(raw: String?, kind: String?): String? =
        raw.orEmpty().replace(Regex(if (kind == "MACOS") "^(?:[A-Z_]+: )+" else "^[A-Z_]+: "), "").trim()
            .removeSuffix(".").ifEmpty { null }

    fun historyTime(iso: String, zone: ZoneId = ZoneId.systemDefault()): String =
        parseInstant(iso)?.let { HISTORY_TIME.format(it.atZone(zone)) } ?: iso

    fun waitLine(ms: Int): String {
        val total = max(0, (ms / 1000.0).roundToInt())
        val minutes = total / 60
        val seconds = total % 60
        if (minutes == 0) return "$seconds s"
        if (minutes >= 60) {
            val rest = minutes % 60
            return if (rest == 0) "${minutes / 60} h" else "${minutes / 60} h $rest min"
        }
        return if (seconds == 0) "$minutes min" else "$minutes min $seconds s"
    }

    fun historyLine(event: SandboxEvent): String = when (event.kind) {
        "CREATED" -> "Created"
        "WOKEN" -> "Woken"
        "STOPPED" -> event.stopReason?.let { "Stopped: ${STOP_WORDS[it] ?: it}" } ?: "Stopped"
        "FAILED" -> event.detail?.takeIf { it.isNotEmpty() }?.let { "Failed: $it" } ?: "Failed"
        "PURGED" -> event.purgeReason?.let { "Deleted: ${PURGE_WORDS[it] ?: it}" } ?: "Deleted"
        "QUEUED" -> "Queued for room"
        "QUEUE_ENDED" -> {
            val after = event.waitedMs?.let { " after ${waitLine(it)}" }.orEmpty()
            when (event.queueOutcome) {
                "STARTED" -> "Started$after in the queue"
                "TIMED_OUT" -> "Left the queue$after: no room"
                "CANCELLED" -> "Left the queue: stopped"
                "CANNOT_FIT" -> "Left the queue: too large to fit"
                else -> "Left the queue"
            }
        }
        else -> event.kind
    }

    /** "1.67 core-hours", "1 core-hour", "0 core-hours": at most two decimals. */
    fun coreHoursLine(coreHours: Double): String {
        val rounded = round(coreHours * 100.0) / 100.0
        val num = formatNumber(rounded, maxDecimals = 2)
        return "$num core-hour${if (rounded == 1.0) "" else "s"}"
    }

    fun coreHoursNumber(coreHours: Double): String {
        val rounded = round(coreHours * 100.0) / 100.0
        return formatNumber(rounded, maxDecimals = 2)
    }

    fun runningNowLine(count: Int, cores: Double, queued: Int = 0): String {
        val n = formatNumber(cores, maxDecimals = 1)
        val running = if (count == 0) {
            "Nothing running now"
        } else {
            val coreWord = if (cores == 1.0) "core" else "cores"
            val chWord = if (cores == 1.0) "core-hour" else "core-hours"
            "$count running now · $n $coreWord · adds $n $chWord an hour"
        }
        return if (queued > 0) "$running · $queued waiting for room" else running
    }

    /** A sandbox's requested size on a starting/waking row: "2 cores · 8 GB · 20 GB disk". */
    fun sandboxSizeLine(row: AccountSandbox): String {
        val cores = row.cpuMillis / 1000.0
        val memGB = row.memoryMiB / 1024.0
        val disk = if (row.isEphemeral) "" else " · ${row.diskGiB} GB disk"
        return "${formatOneDecimal(cores)} ${if (cores == 1.0) "core" else "cores"} · ${formatOneDecimal(memGB)} GB$disk"
    }

    /** Requested CPU/memory and disk reading for a running/seeding sandbox row (web `sandboxResourceStrip`). */
    fun sandboxResourceStrip(row: AccountSandbox): SandboxResourceStrip {
        val cores = row.cpuMillis / 1000.0
        val memGB = row.memoryMiB / 1024.0
        val diskTotalBytes = row.diskGiB * GIB
        val diskUsed = row.diskUsedBytes?.toDoubleOrNull()?.takeIf { it.isFinite() }
        val diskPercent = if (diskUsed != null && diskTotalBytes > 0.0) {
            min(100, max(0, ((diskUsed / diskTotalBytes) * 100.0).roundToInt()))
        } else null
        return SandboxResourceStrip(
            cpu = "${formatOneDecimal(cores)} ${if (cores == 1.0) "core" else "cores"}",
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
    fun turnOffQuestion(running: Int, android: Int = 0, windows: Int = 0, macos: Int = 0): ConfirmQuestion {
        val discarded = android + windows + macos
        val machines = listOfNotNull("Windows".takeIf { windows > 0 }, "macOS".takeIf { macos > 0 }).joinToString(" and ")
        val stops = when {
            discarded > 0 -> listOfNotNull(
                "${if (running == 1) "1 sandbox" else "$running sandboxes"} will stop.",
                "Android devices are discarded.".takeIf { android > 0 },
                "$machines sandboxes are discarded with their files and installed programs.".takeIf { machines.isNotEmpty() },
                "Linux disks are kept for 30 days.".takeIf { running > discarded },
            ).joinToString(" ")
            running == 0 -> "No sandbox is running."
            running == 1 -> "1 running sandbox will stop. It keeps its disk for 30 days."
            else -> "$running running sandboxes will stop. Each keeps its disk for 30 days."
        }
        val actions = if (discarded > 0) "create a sandbox or wake a Linux sandbox" else "create or wake a sandbox"
        return ConfirmQuestion(
            title = "Turn sandboxes off?",
            description = "$stops Agents cannot $actions until you turn this on again.",
        )
    }

    fun deleteQuestion(row: AccountSandbox): ConfirmQuestion {
        val image = imageName(row.imageRef)
        val used = if (row.diskUsedBytes == null) "its ${row.diskGiB} GB disk" else "its disk (${diskLine(row)} used)"
        return ConfirmQuestion(
            title = "Delete this sandbox ($image)?",
            description = "This deletes $used and everything on it now, not after 30 days. It cannot be undone.",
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

    fun monthLabel(month: String): String {
        val ym = parseYearMonth(month) ?: return month
        return MONTH_FULL.format(ym.atDay(1).atStartOfDay(ZoneOffset.UTC))
    }

    fun dayLabel(month: String, day: Int): String {
        val ym = parseYearMonth(month) ?: return "$month-$day"
        return "${MONTH_SHORT.format(ym.atDay(1).atStartOfDay(ZoneOffset.UTC))} $day"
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

    fun decodeUsage(element: JsonElement): SandboxUsage {
        val obj = element as? JsonObject ?: return SandboxUsage(asOf = "")
        val months = (obj["months"] as? JsonArray)?.filterIsInstance<JsonObject>()?.map { m ->
            SandboxMonthUsage(
                month = m.str("month").orEmpty(),
                coreHours = m.dbl("coreHours") ?: 0.0,
                sandboxes = (m["sandboxes"] as? JsonArray)?.filterIsInstance<JsonObject>()?.map(::decodeShare).orEmpty(),
                days = decodeDays(m["days"]),
            )
        }.orEmpty()
        val sandboxes = (obj["sandboxes"] as? JsonArray)?.filterIsInstance<JsonObject>()?.map(::decodeShare).orEmpty()
        val days = decodeDays(obj["days"])
        return SandboxUsage(asOf = obj.str("asOf").orEmpty(), months = months, sandboxes = sandboxes, days = days,
            kinds = (obj["kinds"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty())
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

    private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
    private val MONTH_DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d", Locale.US)
    private val CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.US)
    private val DAY_CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, HH:mm", Locale.US)
    private val DAY_YEAR_CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy, HH:mm", Locale.US)
    private val HISTORY_TIME: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy, h:mm a", Locale.US)
    private val MONTH_FULL: DateTimeFormatter = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.US)
    private val MONTH_SHORT: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM", Locale.US)

    private val STATE_WORDS = mapOf(
        "RESOLVING" to "Starting",
        "PROVISIONING" to "Starting",
        "UNPACKING" to "Starting",
        "STARTING" to "Starting",
        "SEEDING" to "Copying checkout",
        "RUNNING" to "Running",
        "STOPPING" to "Stopping",
        "STOPPED" to "Stopped",
        "CANCELLED" to "Cancelled",
        "WAKING" to "Waking",
        "FAILED" to "Failed",
        "PURGED" to "Deleted",
        "QUEUED" to "Queued",
    )

    private val STOP_WORDS = mapOf(
        "AGENT" to "stopped by an agent",
        "OWNER" to "stopped by you",
        "ADMIN" to "stopped by an administrator",
        "SESSION_ENDED" to "its session ended",
        "TTL" to "its time ran out",
        "IDLE" to "idle for 15 minutes",
        "ACCOUNT_DISABLED" to "the account is disabled",
        "SWITCHED_OFF" to "sandboxes were switched off",
        "LOST" to "its Pod was lost",
        "OUT_OF_MEMORY" to "it ran out of memory",
        "NETWORK_UNCONFINED" to "its network was not confined",
        "NO_CAPACITY" to "no room to wake it right now",
        "TURNED_OFF_IN_SETTINGS" to "turned off in Settings",
    )

    private val PURGE_WORDS = mapOf(
        "OWNER" to "deleted by you",
        "AGENT" to "deleted by an agent",
        "ADMIN" to "deleted by an administrator",
        "EXPIRED" to "30 days after its last stop",
        "FAILED_STALE" to "removed after failing",
        "DISK_LOST" to "its disk was lost",
    )
}
