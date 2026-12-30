import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  matchTimelineMarkers,
  placeMarkerInWindow,
  type RawTimelineMarker,
  type TimelineMarkerWindow,
} from './timeline-markers';
import { broaden, normalizeSearchQuery, stripEmphasis } from './search-query';
import { AROUND_VALUE_RE, parseAroundTarget } from './transcript-around';

const ts = (iso: string) => new Date(iso);

function event(seq: number, iso: string) {
  return { seq, type: 'assistant', payload: { text: `e${seq}` }, ts: ts(iso) };
}

test('placeMarkerInWindow emits head ONLY when before === null', () => {
  const events = [event(10, '2026-12-22T10:10:00.000Z'), event(11, '2026-12-22T10:11:00.000Z')];
  const earlier = ts('2026-12-22T10:05:00.000Z');

  const page1: TimelineMarkerWindow = { events, before: null, after: null, nextEventTs: null };
  assert.equal(placeMarkerInWindow(earlier, page1), 'head');

  const page2: TimelineMarkerWindow = { events, before: 10, after: null, nextEventTs: null };
  assert.equal(placeMarkerInWindow(earlier, page2), null);
});

test('placeMarkerInWindow partitions contiguous pages without gaps or duplicates across boundaries', () => {
  const p1Events = [event(1, '2026-12-22T10:00:00.000Z'), event(2, '2026-12-22T10:10:00.000Z')];
  const p2Events = [event(3, '2026-12-22T10:20:00.000Z'), event(4, '2026-12-22T10:30:00.000Z')];

  const page1: TimelineMarkerWindow = {
    events: p1Events,
    before: null,
    after: 2,
    nextEventTs: ts('2026-12-22T10:20:00.000Z'),
  };
  const page2: TimelineMarkerWindow = {
    events: p2Events,
    before: 3,
    after: null,
    nextEventTs: null,
  };

  // Marker strictly between page 1's last event (10:10) and page 2's first event (10:20) belongs ONLY to page 1.
  const between = ts('2026-12-22T10:15:00.000Z');
  assert.equal(placeMarkerInWindow(between, page1), 2);
  assert.equal(placeMarkerInWindow(between, page2), null);

  // Marker at exact boundary (10:20) belongs ONLY to page 2.
  const exactBoundary = ts('2026-12-22T10:20:00.000Z');
  assert.equal(placeMarkerInWindow(exactBoundary, page1), null);
  assert.equal(placeMarkerInWindow(exactBoundary, page2), 3);

  // Live tail marker past page 2's last event (10:40) belongs ONLY to page 2 (after === null).
  const liveTail = ts('2026-12-22T10:40:00.000Z');
  assert.equal(placeMarkerInWindow(liveTail, page1), null);
  assert.equal(placeMarkerInWindow(liveTail, page2), 4);
});

test('placeMarkerInWindow handles empty sessions and empty beyond-tail pages', () => {
  const at = ts('2026-12-22T10:00:00.000Z');
  assert.equal(placeMarkerInWindow(at, { events: [], before: null, after: null, nextEventTs: null }), 'head');
  assert.equal(placeMarkerInWindow(at, { events: [], before: 10, after: null, nextEventTs: null }), null);
});

test('placeMarkerInWindow respects exactSeq for permission_mode_refusal events', () => {
  const window: TimelineMarkerWindow = {
    events: [event(5, '2026-12-22T10:05:00.000Z'), event(6, '2026-12-22T10:06:00.000Z')],
    before: 5,
    after: 6,
    nextEventTs: ts('2026-12-22T10:07:00.000Z'),
  };
  assert.equal(placeMarkerInWindow(ts('2026-12-22T10:05:30.000Z'), window, 6), 6);
  assert.equal(placeMarkerInWindow(ts('2026-12-22T10:05:30.000Z'), window, 7), null);
});

test('parseAroundTarget distinguishes UUIDs, ISO timestamps, marker ids, and tool_use ids', () => {
  const uuid = '019fc086-c7c7-7c92-8215-778ad8a6280a';
  assert.deepEqual(parseAroundTarget(uuid), { kind: 'uuid', id: uuid });

  const isoZ = '2026-12-22T02:15:35.574Z';
  assert.ok(AROUND_VALUE_RE.test(isoZ));
  const parsedZ = parseAroundTarget(isoZ);
  assert.equal(parsedZ.kind, 'timestamp');
  if (parsedZ.kind === 'timestamp') assert.equal(parsedZ.at.toISOString(), isoZ);

  const isoOffset = '2026-12-22T10:15:35+08:00';
  assert.ok(AROUND_VALUE_RE.test(isoOffset));
  const parsedOff = parseAroundTarget(isoOffset);
  assert.equal(parsedOff.kind, 'timestamp');
  if (parsedOff.kind === 'timestamp') assert.equal(parsedOff.at.toISOString(), '2026-12-22T02:15:35.000Z');

  const evMarker = 'evidence_decision_receipt:35InagWzO4pAsSJpbBEhS@2';
  assert.ok(AROUND_VALUE_RE.test(evMarker));
  assert.deepEqual(parseAroundTarget(evMarker), {
    kind: 'marker',
    markerId: evMarker,
    markerKind: 'evidence_decision_receipt',
    refId: '35InagWzO4pAsSJpbBEhS@2',
  });

  const schedMarker = 'schedule_record:35InagWzO4pAsSJpbBEhS:4';
  assert.ok(AROUND_VALUE_RE.test(schedMarker));
  assert.deepEqual(parseAroundTarget(schedMarker), {
    kind: 'marker',
    markerId: schedMarker,
    markerKind: 'schedule_record',
    refId: '35InagWzO4pAsSJpbBEhS:4',
  });

  assert.deepEqual(parseAroundTarget('toolu_abc123'), { kind: 'tool_use', toolUseId: 'toolu_abc123' });
  assert.equal(AROUND_VALUE_RE.test('not-an-id!'), false);

  const rulingMarker = 'project_ruling:35InagWzO4pAsSJpbBEhS';
  assert.ok(AROUND_VALUE_RE.test(rulingMarker));
  assert.deepEqual(parseAroundTarget(rulingMarker), {
    kind: 'marker',
    markerId: rulingMarker,
    markerKind: 'project_ruling',
    refId: '35InagWzO4pAsSJpbBEhS',
  });
});

test('matchTimelineMarkers matches phrase first, broadens by words, and builds collapsed snippets', () => {
  const markers: RawTimelineMarker[] = [
    {
      id: 'closed_question:q1',
      kind: 'closed_question',
      refId: 'q1',
      at: ts('2026-12-22T10:01:00.000Z'),
      historical: true,
      summary: {
        title: 'Should we ship dark mode first?',
        outcome: 'ANSWERED',
        detail: 'Yes, prioritize dark mode before themes.',
      },
    },
    {
      id: 'project_ruling:r1',
      kind: 'project_ruling',
      refId: 'r1',
      at: ts('2026-12-22T10:02:00.000Z'),
      historical: true,
      summary: {
        title: 'Keep offline HTML exports self-contained',
        outcome: 'LIVE',
        detail: 'No external CDN scripts allowed.',
      },
    },
    {
      id: 'permission_mode_change:2',
      kind: 'permission_mode_change',
      refId: '2',
      at: ts('2026-12-22T10:03:00.000Z'),
      historical: false,
      summary: {
        title: 'Permission mode changed to auto',
        outcome: 'auto',
        meta: { seq: 2, fromMode: 'default', toMode: 'auto', cause: 'OWNER_PICK', reason: 'operator override' },
      },
    },
  ];

  const phraseNorm = normalizeSearchQuery(stripEmphasis('**dark mode**'))!;
  const phraseHits = matchTimelineMarkers(markers, phraseNorm);
  assert.deepEqual(phraseHits.map((h) => h.marker.id), ['closed_question:q1']);
  assert.match(phraseHits[0]!.snippet, /dark mode/i);

  const nonPhrase = normalizeSearchQuery('offline scripts')!;
  assert.equal(matchTimelineMarkers(markers, nonPhrase).length, 0);
  const wide = broaden(nonPhrase)!;
  const wideHits = matchTimelineMarkers(markers, wide);
  assert.deepEqual(wideHits.map((h) => h.marker.id), ['project_ruling:r1']);
  assert.match(wideHits[0]!.snippet, /offline|scripts/i);

  const reasonHits = matchTimelineMarkers(markers, normalizeSearchQuery('operator override')!);
  assert.deepEqual(reasonHits.map((h) => h.marker.id), ['permission_mode_change:2']);
});
