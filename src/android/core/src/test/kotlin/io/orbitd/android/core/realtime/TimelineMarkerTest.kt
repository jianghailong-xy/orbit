package io.orbitd.android.core.realtime

import io.orbitd.android.core.protocol.PermissionModeChange
import io.orbitd.android.core.protocol.Wire
import java.io.File
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.*
import org.junit.Test

class TimelineMarkerTest {
    private fun event(seq: Long, type: String = "assistant") =
        RunEvent(type = type, seq = seq, ts = "2026-12-20T12:00:%02d.000Z".format(seq.coerceIn(0, 59)))

    private fun marker(
        kind: String,
        refId: String,
        afterSeq: TimelineMarkerPlacement,
        at: String = "2026-12-20T12:00:05.000Z",
        meta: JsonObject? = null,
    ) = TimelineMarker(
        id = TimelineMarker.id(kind, refId),
        kind = kind,
        afterSeq = afterSeq,
        at = at,
        refId = refId,
        summary = meta?.let { TimelineMarkerSummary(meta = it) },
    )

    @Test fun decodesEventPageMarkersIncludingHeadNumericAndUnknownKinds() {
        val raw = """
            {
              "events": [
                {"type":"user","seq":10,"ts":"2026-12-20T12:00:01.000Z","payload":{"text":"hi"}},
                {"type":"assistant","seq":11,"ts":"2026-12-20T12:00:02.000Z","payload":{"text":"hello"}}
              ],
              "hasMore": false,
              "anchor": {
                "kind": "marker",
                "id": "open_item:35abc123",
                "seq": null,
                "afterSeq": "head",
                "at": "2026-12-20T12:00:00.000Z"
              },
              "markers": [
                {
                  "id": "open_item:35abc123",
                  "kind": "open_item",
                  "afterSeq": "head",
                  "at": "2026-12-20T12:00:00.000Z",
                  "refId": "35abc123",
                  "summary": {"title": "Check failed", "state": "OPEN"}
                },
                {
                  "id": "owner_request:35req999",
                  "kind": "owner_request",
                  "afterSeq": 11,
                  "at": "2026-12-20T12:00:03.000Z",
                  "refId": "35req999"
                },
                {
                  "id": "future_kind:x1",
                  "kind": "future_kind",
                  "afterSeq": 11,
                  "at": "2026-12-20T12:00:04.000Z",
                  "refId": "x1"
                }
              ]
            }
        """.trimIndent()
        val page = Wire.decode(raw.encodeToByteArray(), EventPage.serializer())
        assertEquals(2, page.events.size)
        assertEquals("marker", page.anchor?.kind)
        assertNull(page.anchor?.seq)
        assertEquals(TimelineMarkerPlacement.Head, page.anchor?.afterSeq)
        assertEquals(3, page.markers.size)
        assertEquals(TimelineMarkerKind.OPEN_ITEM, page.markers[0].kind)
        assertEquals(TimelineMarkerPlacement.Head, page.markers[0].afterSeq)
        assertEquals("Check failed", page.markers[0].summary?.title)
        assertEquals(TimelineMarkerKind.OWNER_REQUEST, page.markers[1].kind)
        assertEquals(TimelineMarkerPlacement.Seq(11L), page.markers[1].afterSeq)
        assertFalse(TimelineMarkerKind.isKnown(page.markers[2].kind))
        assertEquals("future_kind", page.markers[2].kind)
    }

    @Test fun mergesAndTrimsMarkersAcrossTranscriptAndReadingWindow() {
        val mHead = marker(TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT, "p1", TimelineMarkerPlacement.Head, "2026-12-20T11:59:00.000Z")
        val m10 = marker(TimelineMarkerKind.OPEN_ITEM, "item1", TimelineMarkerPlacement.Seq(10L), "2026-12-20T12:00:10.000Z")
        val m50 = marker(TimelineMarkerKind.OWNER_REQUEST, "req1", TimelineMarkerPlacement.Seq(50L), "2026-12-20T12:00:50.000Z")

        var window = ReadingWindow().seed(EventPage(listOf(event(50)), hasMore = true, markers = listOf(m50)))
        assertEquals(listOf(m50), window.markers)

        window = window.older(EventPage(listOf(event(10)), hasMore = false, markers = listOf(mHead, m10)))
        assertEquals(listOf(mHead, m10, m50), window.markers)

        val updated50 = m50.copy(summary = TimelineMarkerSummary(outcome = "DONE"))
        val tail = Transcript().tail(EventPage(listOf(event(50), event(51)), hasMore = true, markers = listOf(updated50)))
        val merged = window.live(tail, following = false)
        assertEquals(listOf(mHead, m10, updated50), merged.markers)
        assertEquals("DONE", merged.markers.last().summary?.outcome)
    }

    @Test fun markerIndexProjectsPermissionModeChangesAndRefusalsAndMatchesUuidOrBase62() {
        val uuid = "019a0000-0000-7000-8000-000000000001"
        val base62 = TimelineMarker.toPublicId(uuid)
        assertNotEquals(uuid, base62)

        val itemMarker = marker(TimelineMarkerKind.OPEN_ITEM, base62, TimelineMarkerPlacement.Seq(12L))
        val modeMarker = marker(
            kind = TimelineMarkerKind.PERMISSION_MODE_CHANGE,
            refId = "1",
            afterSeq = TimelineMarkerPlacement.Seq(10L),
            at = "2026-12-20T12:00:01.000Z",
            meta = buildJsonObject {
                put("seq", JsonPrimitive(1L))
                put("fromMode", JsonPrimitive("default"))
                put("toMode", JsonPrimitive("auto"))
                put("cause", JsonPrimitive("OWNER_PICK"))
                put("client", JsonPrimitive("android"))
            },
        )
        val detailChange = PermissionModeChange("auto", "plan", "OWNER_PICK", "web", "2026-12-20T12:00:05.000Z", seq = 2L)
        val index = TimelineMarkerIndex(listOf(itemMarker, modeMarker))

        assertEquals(itemMarker, index.find(TimelineMarkerKind.OPEN_ITEM, uuid))
        assertEquals(itemMarker, index.find(TimelineMarkerKind.OPEN_ITEM, base62))

        val merged = index.permissionModeChanges(listOf(detailChange))
        assertEquals(listOf(1L, 2L), merged.map { it.seq })
        assertEquals(listOf("auto", "plan"), merged.map { it.toMode })
    }

    @Test fun validatesMarkerIdsAndIsoTimestampsForDeepLinks() {
        assertTrue(TimelineMarker.isValidId("open_item:35abc123"))
        assertTrue(TimelineMarker.isValidId("evidence_decision_receipt:35task1@2"))
        assertTrue(TimelineMarker.isValidId("schedule_record:35sched1:4"))
        assertTrue(TimelineMarker.isValidId("crossing_batch:crossing-batch-35abc"))
        assertFalse(TimelineMarker.isValidId("not_a_marker:123"))
        assertFalse(TimelineMarker.isValidId("open_item:"))
        assertFalse(TimelineMarker.isValidId("open_item:bad id"))

        assertTrue(TimelineMarker.isIsoTimestamp("2026-12-20T12:00:00Z"))
        assertTrue(TimelineMarker.isIsoTimestamp("2026-12-20T12:00:00.123Z"))
        assertTrue(TimelineMarker.isIsoTimestamp("2026-12-20T12:00:00+08:00"))
        assertFalse(TimelineMarker.isIsoTimestamp("2026-12-20"))
        assertFalse(TimelineMarker.isIsoTimestamp("not-a-timestamp"))
    }

    @Test fun retiredTimestampJoinsAndPermissionModeSidePaginationAreAbsentInReader() {
        val root = generateSequence(File("").absoluteFile) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val reader = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/reader/SessionReader.kt").readText()
        assertFalse(
            "SessionReader must not side-paginate /permission-mode-changes",
            reader.contains("\"permission-mode-changes\"") || reader.contains("ModeChangeHistory"),
        )
        val placement = File(root, "src/android/core/src/main/kotlin/io/orbitd/android/core/cards/SessionCardPlacement.kt").readText()
        assertFalse(
            "SessionCardPlacement must not perform timestamp joins",
            placement.contains("rowTimes") || placement.contains("beyondWindow") || placement.contains("momentOf("),
        )
    }
}
