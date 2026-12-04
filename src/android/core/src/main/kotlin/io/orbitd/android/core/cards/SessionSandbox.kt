package io.orbitd.android.core.cards

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * One sandbox as the session panel's Sandboxes row says it: a port of the pure part of web
 * `src/web/src/components/SessionSandboxesStrip.tsx`, `src/web/src/lib/sandboxRows.ts` (OrbitKit `SessionSandbox`), so the
 * words are the same on every client. The fold goes through the shared Background row rule ([BackgroundRow]) with no
 * cut-off: a settled sandbox stays named until it leaves the list, deleted ones included (owner ruling). `SessionSandboxTest`
 * holds the words and the fold against `src/web/src/test/sandboxPayloads.json`, which a real apiserver answered, and the
 * reader's `SandboxesTray` draws it.
 *
 * One more state word is expected later (queued, task 358lWoghZ9HflAgCThzus): an unknown state falls back to its own name
 * rather than failing, so the client keeps drawing while the server is ahead of it.
 */
data class SessionSandbox(
    val id: String,
    val state: String,
    val runsForSessionId: String?,
    val createdAt: String,
    val purpose: String?,
    val imageRef: String,
    val imageDigest: String?,
    val stopReason: String?,
    val purgeReason: String?,
    val purgeAt: String?,
    val purgedAt: String?,
    val stopsAt: String?,
    val diskUsedBytes: String?,
    val diskGiB: Int,
) {
    val deleted: Boolean get() = state == "PURGED"

    /** Running first (those still coming up with them), then stopped and failed, then deleted. */
    internal val rank: Int
        get() = if (deleted) 2 else if (state == "STOPPED" || state == "FAILED") 1 else 0

    /** Between states (web `refetchInterval`): not settled and not running yet, so read again soon. */
    val transitioning: Boolean get() = rank == 0 && state != "RUNNING"

    /** What the sandbox is for, as its creator said: the row's headline. Null on one made before create asked for it. */
    val purposeLine: String? get() = purpose?.trim()?.takeIf { it.isNotEmpty() }

    /** The image's short name: the reference's last path component with its tag, without the registry or a pin it carries. */
    val image: String
        get() {
            val named = imageRef.substringBefore('@')
            val short = named.substringAfterLast('/')
            return short.ifEmpty { imageRef }
        }

    /** The start of its digest ("sha256:" left off), twelve digits; null before the registry has answered. */
    private val digest: String?
        get() {
            val full = imageDigest ?: imageRef.substringAfter('@', "").takeIf { imageRef.contains('@') }
            return full?.removePrefix("sha256:")?.take(12)?.takeIf { it.isNotEmpty() }
        }

    /** The image said once: "orbit-sandbox @5653ad480628", just the short name while there is no digest. */
    val imageLine: String get() = digest?.let { "$image @$it" } ?: image

    /** "1.2 GB of 10 GB", or just the size until the supervisor has measured it; its size alone once it is deleted. */
    val diskLine: String
        get() {
            if (deleted) return "$diskGiB GB disk"
            val bytes = diskUsedBytes?.toDoubleOrNull() ?: return "$diskGiB GB disk"
            val gib = bytes / GIB
            val size = if (gib >= 1) {
                val rounded = (gib * 10).roundToInt()
                if (rounded % 10 == 0) "${rounded / 10} GB" else "${rounded / 10}.${rounded % 10} GB"
            } else "${max(1, (bytes / MIB).roundToInt())} MB"
            return "$size of $diskGiB GB"
        }

    /** "1h 50m left" for a running one; "Disk kept until Jan 3, 2027" for a stopped one; null when it has neither. */
    fun timeLine(now: Instant): String? {
        if (state == "RUNNING" && stopsAt != null) {
            val at = parse(stopsAt) ?: return null
            val minutes = ceil((at.toEpochMilli() - now.toEpochMilli()) / 60_000.0).toInt()
            if (minutes < 1) return "Stops now"
            val h = minutes / 60
            return (if (h > 0) "${h}h " else "") + "${minutes % 60}m left"
        }
        if (state == "STOPPED" && purgeAt != null) {
            val at = parse(purgeAt) ?: return null
            return "Disk kept until " + DAY.format(at.atZone(ZoneId.systemDefault()))
        }
        return null
    }

    /** The state beside the head: "Running", "Stopped: idle for 15 minutes", "Deleted 1m ago". */
    fun stateLine(now: Instant): String {
        if (deleted) {
            val at = purgedAt?.let(::parse)
            if (at != null) {
                val seconds = (now.toEpochMilli() - at.toEpochMilli()) / 1_000.0
                return if (seconds < 10) "Deleted just now" else "Deleted ${span(seconds)} ago"
            }
            return STATE_WORDS.getValue("PURGED")
        }
        if (state == "STOPPED" && stopReason != null) return "Stopped: " + (STOP_WORDS[stopReason] ?: stopReason)
        return STATE_WORDS[state] ?: state
    }

    /** The Delete question's title: what is deleted ("Delete this sandbox (postgres:17)?"). */
    val deleteTitle: String get() = "Delete this sandbox ($image)?"

    /** The Delete question's words: what is deleted, and that it cannot be undone. */
    val deleteDescription: String
        get() {
            val used = if (diskUsedBytes == null) "its $diskGiB GB disk" else "its disk ($diskLine used)"
            return "This deletes $used and everything on it now, not after 30 days. It cannot be undone."
        }

    /** "Dec 3, 2026, 3:39 AM" and the purge reason after it, for a deleted row's tooltip equivalent; null while kept. */
    val deletionDetail: String?
        get() {
            if (!deleted) return null
            val at = purgedAt?.let(::parse) ?: return null
            val timestamp = HISTORY.format(at.atZone(ZoneId.systemDefault()))
            return timestamp + (purgeReason?.let { ": " + (PURGE_WORDS[it] ?: it) } ?: "")
        }

    companion object {
        /** One row of the server's list. */
        fun of(row: JsonObject) = SessionSandbox(
            id = row.text("id").orEmpty(),
            state = row.text("state").orEmpty(),
            runsForSessionId = row.text("runsForSessionId"),
            createdAt = row.text("createdAt").orEmpty(),
            purpose = row.text("purpose"),
            imageRef = row.text("imageRef").orEmpty(),
            imageDigest = row.text("imageDigest"),
            stopReason = row.text("stopReason"),
            purgeReason = row.text("purgeReason"),
            purgeAt = row.text("purgeAt"),
            purgedAt = row.text("purgedAt"),
            stopsAt = row.text("stopsAt"),
            diskUsedBytes = row.text("diskUsedBytes"),
            diskGiB = (row["diskGiB"] as? JsonPrimitive)?.intOrNull ?: 0,
        )

        /** The session's own rows (an apiserver from before the query answers the whole account's), in the panel's order:
         *  running first, then stopped and failed, then deleted, each group newest first (web `orderSandboxes`). */
        fun ordered(list: List<SessionSandbox>, sessionId: String): List<SessionSandbox> =
            list.filter { it.runsForSessionId == sessionId }
                .sortedWith(compareBy(SessionSandbox::rank).thenByDescending { it.createdAt })

        /**
         * The Sandboxes row folded by the Background row's shared rule (web `SessionSandboxesStrip.asBackgroundItem`): a
         * sandbox maps in as id; command = image short name; description = purpose; startedSeq = createdAt; running while
         * not STOPPED/FAILED/PURGED, failed for FAILED, killed otherwise; endedAt = purgedAt ?: purgeAt ?: createdAt. No
         * cut-off: settled sandboxes stay. Null when the session has none.
         */
        fun fold(rows: List<SessionSandbox>): BackgroundRow.Row? {
            val inputs = rows.map { row ->
                BackgroundRow.Input(
                    shellId = row.id,
                    command = row.image,
                    description = row.purposeLine,
                    startedSeq = parse(row.createdAt)?.toEpochMilli() ?: 0L,
                    status = if (row.rank == 0) "running" else if (row.state == "FAILED") "failed" else "killed",
                    endedAt = row.purgedAt ?: row.purgeAt ?: row.createdAt,
                )
            }
            val folded = BackgroundRow.row(inputs, clearedAt = null, sessionLive = true) ?: return null
            return folded.copy(
                label = LABEL,
                accessibilityLabel = A11Y_PREFIX + folded.accessibilityLabel.removePrefix(BackgroundRow.A11Y_PREFIX),
            )
        }

        internal fun parse(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

        /** Web `formatSpan`: "30s", "1m", "2h 5m" under six hours, else "2h"; "1d 3h" under three days, else "4d". */
        internal fun span(seconds: Double): String {
            val s = max(0.0, seconds)
            if (s < 60) return "${max(1.0, floor(s)).toInt()}s"
            if (s < 3_600) return "${floor(s / 60).toInt()}m"
            if (s < 86_400) {
                val h = floor(s / 3_600).toInt()
                val m = floor((s % 3_600) / 60).toInt()
                return if (h < 6 && m > 0) "${h}h ${m}m" else "${h}h"
            }
            val d = floor(s / 86_400).toInt()
            val h = floor((s % 86_400) / 3_600).toInt()
            return if (d < 3 && h > 0) "${d}d ${h}h" else "${d}d"
        }

        /** The row's visible label. */
        const val LABEL = "Sandboxes"
        /** The screen-reader label's start; the count or the one name follows. */
        const val A11Y_PREFIX = "Sandboxes, "

        private const val GIB = 1_073_741_824.0
        private const val MIB = 1_048_576.0
        private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
        private val HISTORY: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d, yyyy, h:mm a", Locale.US)

        /** The states a sandbox is in before and between runs, in words; RUNNING and STOPPED read from their own facts. */
        private val STATE_WORDS = mapOf(
            "RESOLVING" to "Starting",
            "PROVISIONING" to "Starting",
            "UNPACKING" to "Starting",
            "STARTING" to "Starting",
            "SEEDING" to "Copying checkout",
            "RUNNING" to "Running",
            "STOPPING" to "Stopping",
            "STOPPED" to "Stopped",
            "WAKING" to "Waking",
            "FAILED" to "Failed",
            "PURGED" to "Deleted",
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

        /** Why a sandbox's storage was deleted, in words. */
        private val PURGE_WORDS = mapOf(
            "EXPIRED" to "30 days after its last stop",
            "AGENT" to "by an agent",
            "OWNER" to "by you",
            "ACCOUNT_DELETED" to "the account was deleted",
            "RECYCLED" to "recycled to make room for a new sandbox",
        )
    }
}
