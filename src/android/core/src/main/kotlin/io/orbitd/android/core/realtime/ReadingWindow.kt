package io.orbitd.android.core.realtime

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.Serializable

/** A reading window is separate from the replay frontier. Paging cannot move sinceSeq or
 * splice the live tail across an unread gap. Cap the far edge, never the reader's near edge. */
@Serializable
data class ReadingWindow(
    val events: List<RunEvent> = emptyList(),
    val hasOlder: Boolean = false,
    val newerAfter: Long? = null,
    val seeded: Boolean = false,
    val markers: List<TimelineMarker> = emptyList(),
) {
    fun seed(page: EventPage) = ReadingWindow(
        events = page.events.filter { it.durable },
        hasOlder = page.hasMore,
        newerAfter = page.after,
        seeded = true,
        markers = TimelineMarker.merge(emptyList(), page.markers, hasOlder = page.hasMore),
    )
    fun older(page: EventPage): ReadingWindow {
        val merged = merge(page.events, events)
        val kept = merged.take(LIMIT)
        val trimmedTail = merged.size > LIMIT
        val nextHasOlder = page.hasMore && page.events.any { it.durable }
        val nextMarkers = TimelineMarker.merge(
            page.markers,
            markers,
            hasOlder = nextHasOlder,
            maxSeq = if (trimmedTail) kept.lastOrNull()?.seq else null,
        )
        return copy(events = kept, hasOlder = nextHasOlder,
            newerAfter = if (trimmedTail) kept.last().seq else newerAfter, seeded = true,
            markers = nextMarkers)
    }
    fun newer(page: EventPage): ReadingWindow {
        val merged = merge(events, page.events)
        val kept = merged.takeLast(LIMIT)
        val trimmedHead = merged.size > LIMIT
        val nextHasOlder = hasOlder || trimmedHead
        val nextMarkers = TimelineMarker.merge(
            markers,
            page.markers,
            hasOlder = nextHasOlder,
            minSeq = if (trimmedHead) kept.firstOrNull()?.seq else null,
        )
        return copy(events = kept, hasOlder = nextHasOlder,
            newerAfter = page.after, seeded = true, markers = nextMarkers)
    }
    fun live(tail: Transcript, following: Boolean): ReadingWindow {
        if (!tail.seeded || newerAfter != null) return this
        if (!seeded) return seed(EventPage(tail.events, tail.hasMore, markers = tail.markers))
        if (events.isEmpty()) return if (tail.events.isEmpty()) {
            if (tail.markers == markers) this else copy(markers = TimelineMarker.merge(markers, tail.markers, hasOlder = hasOlder))
        } else seed(EventPage(tail.events, tail.hasMore, markers = tail.markers))
        if (tail.events === events) {
            return if (tail.markers.isEmpty() || tail.markers == markers) this
            else copy(markers = TimelineMarker.merge(markers, tail.markers, hasOlder = hasOlder))
        }
        // A resync can replace the entire tail. A reader in history keeps their window and
        // explicitly pages across the gap; a pinned reader can take the fresh tail immediately.
        val overlaps = tail.events.isEmpty() ||
            tail.events.first().seq <= events.last().seq && tail.events.last().seq >= events.first().seq
        if (!overlaps) return if (following) seed(EventPage(tail.events, tail.hasMore, markers = tail.markers))
            else copy(newerAfter = events.lastOrNull()?.seq)
        val merged = merge(events, tail.events)
        if (!following && merged.size > LIMIT) return copy(newerAfter = events.lastOrNull()?.seq)
        val kept = merged.takeLast(LIMIT)
        val trimmedHead = merged.size > LIMIT
        val tailOldest = tail.events.firstOrNull()?.seq
        val extendedOlderByTail = tail.hasMore && tailOldest != null && tailOldest < events.first().seq &&
            kept.firstOrNull()?.seq == tailOldest
        val nextHasOlder = hasOlder || trimmedHead || extendedOlderByTail
        val nextMarkers = TimelineMarker.merge(
            markers,
            tail.markers,
            hasOlder = nextHasOlder,
            minSeq = if (trimmedHead) kept.firstOrNull()?.seq else null,
        )
        return copy(events = kept, hasOlder = nextHasOlder, markers = nextMarkers)
    }
    companion object {
        const val LIMIT = 2_000
        private fun merge(a: List<RunEvent>, b: List<RunEvent>) =
            (a + b).filter { it.durable }.associateBy { it.seq }.values.sortedBy { it.seq }
    }
}

class TranscriptApi(private val api: OrbitApi, private val handle: SessionHandle, private val id: String) {
    suspend fun page(query: Pair<String, String>): EventPage = Wire.decode(api.request(handle,
        ApiRequest(listOf("sessions", id, "events", "page"),
            query = listOf(query, "limit" to "200", "maxPayload" to "2048"))).body, EventPage.serializer())
    suspend fun full(seq: Long): RunEvent = Wire.decode(api.request(handle,
        ApiRequest(listOf("sessions", id, "events", "$seq", "full"), maxResponseBytes = 40L * 1024 * 1024)).body, RunEvent.serializer())
    suspend fun searchEvents(q: String, limit: Int = 200): EventSearchResponse = Wire.decode(api.request(handle,
        ApiRequest(listOf("sessions", id, "events", "search"),
            query = listOf("q" to q, "limit" to "$limit"))).body, EventSearchResponse.serializer())
}

/** One matching event from `GET /sessions/:id/events/search` (web parity: `EventSearchHit`). */
@Serializable
data class EventSearchHit(
    val seq: Long,
    val type: String = "",
    val toolName: String? = null,
    val ts: String = "",
    val snippet: String = "",
)

/** `GET /sessions/:id/events/search` response (web parity: `EventSearchResponse`). */
@Serializable
data class EventSearchResponse(
    val q: String = "",
    val total: Int = 0,
    val totalCapped: Boolean = false,
    val hits: List<EventSearchHit> = emptyList(),
)
