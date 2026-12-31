package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import java.time.Instant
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
 * An unknown state falls back to its own name rather than failing, so the client keeps drawing while the server is ahead
 * of it. A queued sandbox's words (§16.8) are held against `src/web/src/test/sandboxQueuePayloads.json`.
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
    val purgeAt: String?,
    val purgedAt: String?,
    val stopsAt: String?,
    val diskUsedBytes: String?,
    val diskGiB: Int,
    /** While `QUEUED` for room (§16.5): its place in line, and since when it has waited. Null in any other state, and
     *  absent from an apiserver that predates the queue. Since S35 it waits until room frees: no time it stops waiting. */
    val queuePosition: Int? = null,
    val queuedAt: String? = null,
    val kind: String? = null,
    val failure: String? = null,
    /** An Android, Windows or macOS machine's profile (`api36-phone`, `win11-dev`, `macos26-dev`); null for Linux. */
    val profile: String? = null,
    /** When its latest run started; null until it has run, or from an older apiserver. */
    val runStartedAt: String? = null,
    val cpuMillis: Int? = null,
    val memoryMiB: Int? = null,
) {
    val deleted: Boolean get() = state == "PURGED"

    /** Android, Windows and macOS machines are discarded on stop: no disk is kept, and they cannot be woken (web `isEphemeral`). */
    val isEphemeral: Boolean get() = kind == "ANDROID" || kind == "WINDOWS" || kind == "MACOS"

    /** What it runs, after its system's name: an Android, Windows or macOS machine's profile, else its image. */
    val machineDetail: String? get() = if (isEphemeral) profile?.takeIf { it.isNotEmpty() } else image

    /** "Linux · orbit-sandbox", "Windows · win11-dev", "Android · api36-phone", "macOS · macos26-dev" (web `machineLabel`). */
    val machineLabel: String get() = SandboxOs.label(kind, machineDetail)

    /** What Stop's question says for an Android, Windows or macOS machine (web `ephemeralStopCopy`); null for Linux, whose words
     *  are the panel's own. */
    val stopMessage: String?
        get() = when (kind) {
            "WINDOWS" -> AccountSandboxes.WINDOWS_STOP_COPY
            "MACOS" -> AccountSandboxes.MACOS_STOP_COPY
            "ANDROID" -> AccountSandboxes.ANDROID_STOP_COPY
            else -> null
        }

    /** Running first (those still coming up with them), then stopped, cancelled and failed, then deleted. */
    internal val rank: Int
        get() = if (deleted) 2 else if (state == "STOPPED" || state == "CANCELLED" || state == "FAILED") 1 else 0

    /** Between states (web `refetchInterval`): not settled and not running yet, so read again soon. */
    val transitioning: Boolean get() = rank == 0 && state != "RUNNING"

    /** What the sandbox is for, as its creator said: the row's headline. Null on one made before create asked for it. */
    val purposeLine: String? get() = purpose?.trim()?.takeIf { it.isNotEmpty() }

    /** The image's short name: the reference's last path component with its tag, without the registry or a pin it carries. */
    val image: String get() = AccountSandboxes.imageName(imageRef)

    /** "2 cores · 8 GB memory", the size it asked for; null when the answer leaves either out (web `sandboxComputeLine`). */
    fun computeLine(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        if (cpuMillis == null || memoryMiB == null) null else AccountSandboxes.sandboxComputeLine(cpuMillis, memoryMiB, l10n)

    /** "1.2 GB of 10 GB", or just the size until the supervisor has measured it; its size alone once it is deleted. Null
     *  for an Android, Windows or macOS machine, which keeps no disk (web `accountDiskLine`). */
    val diskLine: String?
        get() {
            if (isEphemeral) return null
            if (deleted) return "$diskGiB GB disk"
            val bytes = diskUsedBytes?.toDoubleOrNull() ?: return "$diskGiB GB disk"
            val gib = bytes / GIB
            val size = if (gib >= 1) {
                val rounded = (gib * 10).roundToInt()
                if (rounded % 10 == 0) "${rounded / 10} GB" else "${rounded / 10}.${rounded % 10} GB"
            } else "${max(1, (bytes / MIB).roundToInt())} MB"
            return "$size of $diskGiB GB"
        }

    fun timeLine(now: Instant, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
        AccountSandboxes.timeLine(accountSnapshot(), now, l10n = l10n)

    /** Why a macOS sandbox failed, for its row's second line: a person may have to put it right (its Mac is locked). Null
     *  for every other kind and state (web `SandboxRow`; docs/mocks/macos-sandbox, Q2). */
    val failureLine: String?
        get() = if (kind == "MACOS" && state == "FAILED") AccountSandboxes.failureReason(failure, kind) else null

    /** The state beside the head: "Running", "Stopped: idle for 15 minutes", "Deleted 1m ago". */
    fun stateLine(now: Instant, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val base = AccountSandboxes.stateLine(accountSnapshot(), l10n)
        if (deleted) {
            val at = purgedAt?.let(::parse) ?: return base
            val seconds = (now.toEpochMilli() - at.toEpochMilli()) / 1_000.0
            val whenText = if (seconds < 10) l10n.t(Sessions.ownerRequestJustNow)
            else SpanWords.ago("${span(seconds)} ago", l10n)
            return "$base $whenText"
        }
        return base
    }

    private fun accountSnapshot() = AccountSandbox(
        id = id, state = state, createdAt = createdAt, imageRef = imageRef, diskGiB = diskGiB,
        diskUsedBytes = diskUsedBytes, stopReason = stopReason, stopsAt = stopsAt, purgeAt = purgeAt,
        purgedAt = purgedAt, queuePosition = queuePosition, queuedAt = queuedAt, runStartedAt = runStartedAt,
        kind = kind,
    )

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
            purgeAt = row.text("purgeAt"),
            purgedAt = row.text("purgedAt"),
            stopsAt = row.text("stopsAt"),
            diskUsedBytes = row.text("diskUsedBytes"),
            diskGiB = (row["diskGiB"] as? JsonPrimitive)?.intOrNull ?: 0,
            queuePosition = (row["queuePosition"] as? JsonPrimitive)?.intOrNull,
            queuedAt = row.text("queuedAt"),
            kind = row.text("kind"),
            failure = row.text("failure"),
            profile = row.text("profile"),
            runStartedAt = row.text("runStartedAt"),
            cpuMillis = (row["cpuMillis"] as? JsonPrimitive)?.intOrNull,
            memoryMiB = (row["memoryMiB"] as? JsonPrimitive)?.intOrNull,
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
                    command = row.machineLabel,
                    description = row.purposeLine,
                    startedSeq = parse(row.createdAt)?.toEpochMilli() ?: 0L,
                    status = if (row.rank == 0) "running" else if (row.state == "FAILED") "failed" else "killed",
                    endedAt = row.purgedAt ?: row.purgeAt ?: row.createdAt,
                )
            }
            var folded = BackgroundRow.row(inputs, clearedAt = null, sessionLive = true) ?: return null
            // A queued one is named and marked with the running ones but counted apart (§16.8): "1 running · 1 queued",
            // or "1 queued" with none running.
            val queued = rows.count { it.state == "QUEUED" }
            if (queued > 0) {
                val running = rows.count { it.rank == 0 } - queued
                val parts = listOfNotNull(
                    if (running > 0) BackgroundRow.CountPart("running", "$running running") else null,
                    BackgroundRow.CountPart("queued", "$queued queued"),
                )
                val line = parts.joinToString(" · ") { it.text }
                folded = folded.copy(countParts = parts, countLine = line, accessibilityLabel = BackgroundRow.A11Y_PREFIX + line)
            }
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

        fun stopReasonWord(reason: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
            AccountSandboxes.stopWord(reason, l10n)
    }
}
