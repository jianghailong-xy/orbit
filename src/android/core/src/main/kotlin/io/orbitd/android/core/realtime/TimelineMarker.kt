package io.orbitd.android.core.realtime

import io.orbitd.android.core.protocol.PermissionModeChange
import io.orbitd.android.core.protocol.PermissionModeRefusal
import io.orbitd.android.core.protocol.PermissionModes
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import java.math.BigInteger
import java.time.Instant

/** Canonical marker families returned by `GET /sessions/:id/events/page` (`markers[]`), matching `src/shared/src/timelineMarkers.ts`. */
object TimelineMarkerKind {
    const val CRITERIA_DECISION_RECEIPT = "criteria_decision_receipt"
    const val EVIDENCE_DECISION_RECEIPT = "evidence_decision_receipt"
    const val ACCEPTANCE_CONFIRMATION_RECEIPT = "acceptance_confirmation_receipt"
    const val OWNER_DECISION_RECEIPT = "owner_decision_receipt"
    const val REVIEWER_RETURN = "reviewer_return"
    const val PROMOTION_RECEIPT = "promotion_receipt"
    const val PROMOTION_BLOCKED = "promotion_blocked"
    const val CLOSED_QUESTION = "closed_question"
    const val PROJECT_DONE_RECEIPT = "project_done_receipt"
    const val PERMISSION_MODE_CHANGE = "permission_mode_change"
    const val PERMISSION_MODE_REFUSAL = "permission_mode_refusal"
    const val OPEN_ITEM = "open_item"
    const val OWNER_REQUEST = "owner_request"
    const val CROSSING_BATCH = "crossing_batch"
    const val SCHEDULE_CARD = "schedule_card"
    const val SCHEDULE_RECORD = "schedule_record"
    const val SCHEDULE_RUN_REPORT = "schedule_run_report"

    val ALL: Set<String> = setOf(
        CRITERIA_DECISION_RECEIPT,
        EVIDENCE_DECISION_RECEIPT,
        ACCEPTANCE_CONFIRMATION_RECEIPT,
        OWNER_DECISION_RECEIPT,
        REVIEWER_RETURN,
        PROMOTION_RECEIPT,
        PROMOTION_BLOCKED,
        CLOSED_QUESTION,
        PROJECT_DONE_RECEIPT,
        PERMISSION_MODE_CHANGE,
        PERMISSION_MODE_REFUSAL,
        OPEN_ITEM,
        OWNER_REQUEST,
        CROSSING_BATCH,
        SCHEDULE_CARD,
        SCHEDULE_RECORD,
        SCHEDULE_RUN_REPORT,
    )

    fun isKnown(value: String): Boolean = value in ALL
}

/**
 * Server-computed placement of a [TimelineMarker] within its page:
 * - [Head]: render before the first event of page 1 (emitted ONLY when `before == null`)
 * - [Seq]: render immediately after the transcript row covering or preceding [seq].
 */
@Serializable(with = TimelineMarkerPlacementSerializer::class)
sealed interface TimelineMarkerPlacement : Comparable<TimelineMarkerPlacement> {
    data object Head : TimelineMarkerPlacement
    data class Seq(val seq: Long) : TimelineMarkerPlacement

    val seqOrNull: Long? get() = (this as? Seq)?.seq

    override fun compareTo(other: TimelineMarkerPlacement): Int = when {
        this === other -> 0
        this is Head -> if (other is Head) 0 else -1
        other is Head -> 1
        else -> (this as Seq).seq.compareTo((other as Seq).seq)
    }
}

object TimelineMarkerPlacementSerializer : KSerializer<TimelineMarkerPlacement> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("TimelineMarkerPlacement", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): TimelineMarkerPlacement {
        if (decoder is JsonDecoder) {
            val element = decoder.decodeJsonElement()
            val primitive = element as? JsonPrimitive
                ?: throw SerializationException("Invalid TimelineMarkerPlacement: $element")
            if (!primitive.isString) {
                val seq = primitive.longOrNull
                    ?: throw SerializationException("Invalid numeric TimelineMarkerPlacement: $primitive")
                return TimelineMarkerPlacement.Seq(seq)
            }
            val raw = primitive.content
            if (raw == "head") return TimelineMarkerPlacement.Head
            return raw.toLongOrNull()?.let { TimelineMarkerPlacement.Seq(it) }
                ?: throw SerializationException("Invalid TimelineMarkerPlacement: $raw")
        }
        val raw = decoder.decodeString()
        if (raw == "head") return TimelineMarkerPlacement.Head
        return raw.toLongOrNull()?.let { TimelineMarkerPlacement.Seq(it) }
            ?: throw SerializationException("Invalid TimelineMarkerPlacement: $raw")
    }

    override fun serialize(encoder: Encoder, value: TimelineMarkerPlacement) {
        if (encoder is JsonEncoder) {
            when (value) {
                TimelineMarkerPlacement.Head -> encoder.encodeJsonElement(JsonPrimitive("head"))
                is TimelineMarkerPlacement.Seq -> encoder.encodeJsonElement(JsonPrimitive(value.seq))
            }
        } else {
            when (value) {
                TimelineMarkerPlacement.Head -> encoder.encodeString("head")
                is TimelineMarkerPlacement.Seq -> encoder.encodeLong(value.seq)
            }
        }
    }
}

/** Sanitized, read-only display metadata carried on a [TimelineMarker]. Never carries `commitToken` or secrets. */
@Serializable
data class TimelineMarkerSummary(
    val title: String = "",
    val outcome: String? = null,
    val detail: String? = null,
    val live: Boolean? = null,
    val meta: JsonObject? = null,
)

/**
 * Server-projected timeline marker ("pointer-from-page, state-from-door", Tier 2 Option B2).
 *
 * Clients place markers strictly by [afterSeq] (`Long | "head"`) and hydrate live mutable standing
 * and action credentials (`commitToken` / `crossingKey`) from authenticated control-plane reads by [refId].
 */
@Serializable
data class TimelineMarker(
    val id: String,
    val kind: String,
    val refId: String,
    val at: String,
    val afterSeq: TimelineMarkerPlacement,
    val summary: TimelineMarkerSummary? = null,
) {
    /** Project a `permission_mode_change` marker into [PermissionModeChange] without `/permission-mode-changes` side-pagination. */
    fun toPermissionModeChange(): PermissionModeChange? {
        if (kind != TimelineMarkerKind.PERMISSION_MODE_CHANGE) return null
        val meta = summary?.meta
        val seq = (meta?.get("seq") as? JsonPrimitive)?.longOrNull ?: refId.toLongOrNull()
        val toMode = meta?.text("toMode") ?: summary?.outcome ?: return null
        val cause = meta?.text("cause") ?: return null
        return PermissionModeChange(
            fromMode = meta.text("fromMode"),
            toMode = toMode,
            cause = cause,
            client = meta.text("client"),
            at = at,
            seq = seq,
            requestedMode = meta.text("requestedMode"),
            reason = meta.text("reason"),
        )
    }

    /** Project a `permission_mode_refusal` marker into [PermissionModeRefusal]. */
    fun toPermissionModeRefusal(): PermissionModeRefusal? {
        if (kind != TimelineMarkerKind.PERMISSION_MODE_REFUSAL) return null
        val meta = summary?.meta
        val seq = (meta?.get("seq") as? JsonPrimitive)?.longOrNull
            ?: refId.toLongOrNull()
            ?: afterSeq.seqOrNull
            ?: return null
        val mode = meta?.text("mode") ?: return null
        val requested = meta.text("requested") ?: PermissionModes.AUTO
        val reason = summary?.detail?.trim().orEmpty()
        return PermissionModeRefusal(seq = seq, at = at, mode = mode, requested = requested, reason = reason)
    }

    companion object {
        private const val ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
        private val UUID_RE = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
        private val ISO_TIMESTAMP_RE = Regex("""^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$""")
        private const val CROSSING_BATCH_PREFIX = "crossing-batch-"

        /** Build the canonical `<kind>:<refId>` marker id used across page responses and `?around=`. */
        fun id(kind: String, refId: String): String = "$kind:$refId"

        /** Parse `<kind>:<refId>` into `(kind, refId)`, or null when [value] is not a known marker id. */
        fun parseId(value: String): Pair<String, String>? {
            val sep = value.indexOf(':')
            if (sep <= 0 || sep == value.length - 1) return null
            val kind = value.substring(0, sep)
            if (!TimelineMarkerKind.isKnown(kind)) return null
            val refId = value.substring(sep + 1)
            if (refId.isEmpty() || refId.any { it.isWhitespace() }) return null
            return kind to refId
        }

        fun isValidId(value: String): Boolean = parseId(value) != null

        fun isIsoTimestamp(value: String): Boolean {
            if (!ISO_TIMESTAMP_RE.matches(value)) return false
            return runCatching { java.time.OffsetDateTime.parse(value).toInstant() }.isSuccess
        }

        /** Canonical sort matching server `compareTimelineMarkers`: `afterSeq` asc (`head` first), then `at` asc, then `id` asc. */
        fun compare(a: TimelineMarker, b: TimelineMarker): Int {
            val seqCmp = a.afterSeq.compareTo(b.afterSeq)
            if (seqCmp != 0) return seqCmp
            val aInstant = runCatching { java.time.OffsetDateTime.parse(a.at).toInstant() }.getOrNull()
            val bInstant = runCatching { java.time.OffsetDateTime.parse(b.at).toInstant() }.getOrNull()
            if (aInstant != null && bInstant != null) {
                val timeCmp = aInstant.compareTo(bInstant)
                if (timeCmp != 0) return timeCmp
            }
            val rawCmp = a.at.compareTo(b.at)
            if (rawCmp != 0) return rawCmp
            return a.id.compareTo(b.id)
        }

        /**
         * Merge [incoming] page markers into [existing] across `tail`, `older`, `newer`, `?around=`, and window trims.
         * - Deduplicates by `id` (incoming wins on update).
         * - Drops [TimelineMarkerPlacement.Head] whenever [hasOlder] is true.
         * - Drops [TimelineMarkerPlacement.Seq] outside `[minSeq, maxSeq]` when bounds are provided.
         */
        fun merge(
            existing: List<TimelineMarker>,
            incoming: List<TimelineMarker>,
            hasOlder: Boolean,
            minSeq: Long? = null,
            maxSeq: Long? = null,
        ): List<TimelineMarker> {
            if (existing.isEmpty() && incoming.isEmpty()) return emptyList()
            val byId = LinkedHashMap<String, TimelineMarker>(existing.size + incoming.size)
            existing.forEach { byId[it.id] = it }
            incoming.forEach { byId[it.id] = it }
            return byId.values.filter { marker ->
                when (val placement = marker.afterSeq) {
                    TimelineMarkerPlacement.Head -> !hasOlder
                    is TimelineMarkerPlacement.Seq ->
                        (minSeq == null || placement.seq >= minSeq) &&
                            (maxSeq == null || placement.seq <= maxSeq)
                }
            }.sortedWith(Comparator(::compare))
        }

        /** Normalize a marker `refId` into a spelling-independent key (handles UUID vs Base62 public ids). */
        fun normalizedRefKey(kind: String, refId: String): String = when (kind) {
            TimelineMarkerKind.EVIDENCE_DECISION_RECEIPT -> {
                val sep = refId.indexOf('@')
                if (sep <= 0) refId
                else "${canonicalOrRaw(refId.substring(0, sep))}@${refId.substring(sep + 1)}"
            }
            TimelineMarkerKind.SCHEDULE_RECORD -> {
                val sep = refId.indexOf(':')
                if (sep <= 0) refId
                else "${canonicalOrRaw(refId.substring(0, sep))}:${refId.substring(sep + 1)}"
            }
            TimelineMarkerKind.CROSSING_BATCH -> {
                val raw = refId.removePrefix(CROSSING_BATCH_PREFIX)
                CROSSING_BATCH_PREFIX + canonicalOrRaw(raw)
            }
            TimelineMarkerKind.PERMISSION_MODE_CHANGE,
            TimelineMarkerKind.PERMISSION_MODE_REFUSAL -> refId
            else -> canonicalOrRaw(refId)
        }

        fun canonicalId(value: String): String? {
            if (UUID_RE.matches(value)) return value.lowercase()
            if (value.isEmpty() || value.length > 22 || value.any { it !in ALPHABET }) return null
            var number = BigInteger.ZERO
            val base = BigInteger.valueOf(62)
            value.forEach { ch -> number = number.multiply(base).add(BigInteger.valueOf(ALPHABET.indexOf(ch).toLong())) }
            if (number.bitLength() > 128) return null
            val hex = number.toString(16).padStart(32, '0')
            return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
        }

        fun toPublicId(value: String): String {
            val uuid = canonicalId(value) ?: return value
            var number = BigInteger(uuid.replace("-", ""), 16)
            if (number.signum() == 0) return "0"
            val out = StringBuilder()
            val base = BigInteger.valueOf(62)
            while (number.signum() > 0) {
                val (q, r) = number.divideAndRemainder(base)
                out.append(ALPHABET[r.toInt()])
                number = q
            }
            return out.reverse().toString()
        }

        private fun canonicalOrRaw(value: String): String = canonicalId(value) ?: value
    }
}

/** Fast lookup index over a window's merged [TimelineMarker]s for "pointer-from-page, state-from-door" hydration. */
class TimelineMarkerIndex(val markers: List<TimelineMarker>) {
    private val byLookupKey: Map<String, TimelineMarker>
    private val byId: Map<String, TimelineMarker>
    val acceptanceMarker: TimelineMarker?
    val projectDoneMarker: TimelineMarker?

    init {
        val lookup = HashMap<String, TimelineMarker>(markers.size)
        val ids = HashMap<String, TimelineMarker>(markers.size)
        var acceptance: TimelineMarker? = null
        var done: TimelineMarker? = null
        for (marker in markers) {
            ids[marker.id] = marker
            lookup[lookupKey(marker.kind, marker.refId)] = marker
            if (marker.kind == TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT) acceptance = marker
            if (marker.kind == TimelineMarkerKind.PROJECT_DONE_RECEIPT) done = marker
        }
        byLookupKey = lookup
        byId = ids
        acceptanceMarker = acceptance
        projectDoneMarker = done
    }

    private fun lookupKey(kind: String, refId: String): String =
        "$kind\u0000${TimelineMarker.normalizedRefKey(kind, refId)}"

    fun find(kind: String, refId: String): TimelineMarker? = byLookupKey[lookupKey(kind, refId)]

    fun findById(id: String): TimelineMarker? {
        byId[id]?.let { return it }
        val (kind, refId) = TimelineMarker.parseId(id) ?: return null
        return find(kind, refId)
    }

    /** Merge `permission_mode_change` markers across loaded pages with the session detail's newest changes. */
    fun permissionModeChanges(merging: List<PermissionModeChange>): List<PermissionModeChange> {
        val bySeq = HashMap<Long, PermissionModeChange>()
        val unsequenced = mutableListOf<PermissionModeChange>()
        markers.forEach { marker ->
            if (marker.kind == TimelineMarkerKind.PERMISSION_MODE_CHANGE) {
                val change = marker.toPermissionModeChange() ?: return@forEach
                val seq = change.seq
                if (seq != null) bySeq[seq] = change else unsequenced += change
            }
        }
        // Session detail's entry wins on the same seq (e.g. attributeEngineConfirmation updates).
        merging.forEach { change ->
            val seq = change.seq
            if (seq != null) bySeq[seq] = change else unsequenced += change
        }
        return bySeq.values.sortedBy { it.seq ?: 0L } + unsequenced
    }

    /** Merge `permission_mode_refusal` markers with live event refusals by `seq`. */
    fun permissionModeRefusals(merging: List<PermissionModeRefusal>): List<PermissionModeRefusal> {
        val bySeq = HashMap<Long, PermissionModeRefusal>()
        markers.forEach { marker ->
            if (marker.kind == TimelineMarkerKind.PERMISSION_MODE_REFUSAL) {
                marker.toPermissionModeRefusal()?.let { bySeq[it.seq] = it }
            }
        }
        merging.forEach { if (it.seq >= 0L) bySeq[it.seq] = it }
        return bySeq.values.sortedBy { it.seq }
    }
}
