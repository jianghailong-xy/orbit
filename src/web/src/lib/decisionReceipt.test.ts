import { timelineMarkerId, type TimelineMarker } from '@orbit/shared';
import { describe, expect, it } from 'vitest';
import {
  canonicalTimelineMarkerId,
  createTimelinePlacementSource,
  criteriaDecisionReceiptRows,
  isPreWindowMoment,
  mergeTimelineMarkers,
  missingLiveTailMarkersSignature,
  permissionModeChangesFromMarkers,
  placeAcceptanceConfirmationMarker,
  placeTimelineMarker,
  trimTimelineMarkersForWindow,
} from './decisionReceipt';
import type {
  CriteriaDecisionReply,
  PendingCriteriaDecisionQueue,
  SettledCriteriaDecision,
} from '../components/CriteriaDecisionCard';

const SEAL = '6b1d02e4c8a1f3d5b7e9a2c4f6081a3c5e7f9b1d3a5c7e9f1b3d5a7c9e1f3b5d';
const DECIDED_AT = '2026-09-13T13:09:34.230Z';

const EVENTS = [
  { seq: 1, ts: '2026-09-13T12:50:00.000Z' },
  { seq: 2, ts: '2026-09-13T12:53:55.000Z' },
  { seq: 3 },
  { seq: 4, ts: '2026-09-13T13:20:00.000Z' },
];

function marker(
  kind: TimelineMarker['kind'],
  refId: string,
  afterSeq: TimelineMarker['afterSeq'],
  at = DECIDED_AT,
  summary: TimelineMarker['summary'] = { title: `${kind}:${refId}` },
): TimelineMarker {
  return {
    id: timelineMarkerId(kind, refId),
    kind,
    refId,
    at,
    afterSeq,
    summary,
  };
}

function settled(over: Partial<SettledCriteriaDecision> = {}): SettledCriteriaDecision {
  return {
    intentId: '2SXZNKDyOUtFL540SQ0oz2',
    decision: 'APPROVE',
    decidedAt: DECIDED_AT,
    baseSeal: SEAL,
    resultingSeal: 'f'.repeat(64),
    ...over,
  };
}

function queue(rows: SettledCriteriaDecision[]): PendingCriteriaDecisionQueue {
  return {
    readAt: '2026-09-13T13:20:00.000Z',
    projectId: '34MPiBgZ80YpSKt0lmTQA',
    count: 0,
    oldestAgeSeconds: null,
    decidableCount: 0,
    pending: [],
    settled: rows,
  };
}

const REPLY: CriteriaDecisionReply = {
  channel: 'SESSION',
  sessionId: '4loVMXEZpNVNZAWLb9Wq4D',
  sessionTitle: 'Update project constraints 1, 3 and criterion 2',
  turnId: '2kQ7xVb9LmN3pR5sT8wYz',
  sentAt: '2026-09-13T13:09:35.000Z',
};

describe('server-projected timeline marker placement', () => {
  it('places strictly from marker.afterSeq and ignores disagreeing client event clocks', () => {
    // Event clocks would place DECIDED_AT after seq 2, while the server projected afterSeq = 4.
    const source = createTimelinePlacementSource({
      markers: [
        marker('criteria_decision_receipt', '2SXZNKDyOUtFL540SQ0oz2', 4),
        marker('open_item', 'item-head', 'head', '2026-09-13T13:59:00.000Z'),
      ],
      markersSupported: true,
      hasMoreOlder: false,
      fallbackEvents: EVENTS,
    });

    expect(
      placeTimelineMarker(source, 'criteria_decision_receipt', '2SXZNKDyOUtFL540SQ0oz2', {
        at: DECIDED_AT,
      }),
    ).toBe(4);
    expect(
      placeTimelineMarker(source, 'open_item', 'item-head', {
        at: '2026-09-13T13:59:00.000Z',
      }),
    ).toBe('head');
    // Unprojected markers never fall back to client timestamp joins when page.markers is active.
    expect(
      placeTimelineMarker(source, 'open_item', 'unprojected', {
        at: DECIDED_AT,
      }),
    ).toBeNull();
  });

  it('withholds head markers while older pages remain unloaded, then places them once page 1 arrives', () => {
    const headMarker = marker('promotion_receipt', 'promo-1', 'head', '2026-09-13T12:00:00.000Z');
    const partialWindow = createTimelinePlacementSource({
      markers: [headMarker],
      markersSupported: true,
      hasMoreOlder: true,
      fallbackEvents: EVENTS,
    });
    expect(placeTimelineMarker(partialWindow, 'promotion_receipt', 'promo-1')).toBeNull();

    const pageOne = createTimelinePlacementSource({
      markers: [headMarker],
      markersSupported: true,
      hasMoreOlder: false,
      fallbackEvents: EVENTS,
    });
    expect(placeTimelineMarker(pageOne, 'promotion_receipt', 'promo-1')).toBe('head');
  });

  it('matches the singleton acceptance_confirmation_receipt marker by confirmedAt instant', () => {
    const source = createTimelinePlacementSource({
      markers: [
        marker('acceptance_confirmation_receipt', '35ConfirmRowId', 3, '2026-09-13T13:00:00Z'),
      ],
      markersSupported: true,
      hasMoreOlder: false,
      fallbackEvents: EVENTS,
    });
    expect(
      placeAcceptanceConfirmationMarker(source, '2026-09-13T13:00:00.000Z'),
    ).toBe(3);
    expect(
      placeAcceptanceConfirmationMarker(source, '2026-09-13T13:05:00.000Z'),
    ).toBeNull();
  });

  it('merges markers across tail, loadOlder, loadNewer, and ?around= by canonical id', () => {
    const tail = [
      marker('open_item', 'item-2', 12, '2026-09-13T13:10:00.000Z'),
      marker('permission_mode_change', '15', 15, '2026-09-13T13:15:00.000Z'),
    ];
    // Duplicate submission preserves reference identity so memoized subtrees do not re-render.
    expect(mergeTimelineMarkers(tail, [tail[0]!])).toBe(tail);

    const older = [
      marker('acceptance_confirmation_receipt', 'conf-1', 'head', '2026-09-13T12:00:00.000Z'),
      marker('open_item', 'item-1', 4, '2026-09-13T12:55:00.000Z'),
    ];
    const updatedItem2 = marker('open_item', 'item-2', 12, '2026-09-13T13:10:00.000Z', {
      title: 'Resolved item',
      outcome: 'HANDLED',
    });
    const merged = mergeTimelineMarkers(tail, [...older, updatedItem2]);
    expect(merged.map((m) => [m.id, m.afterSeq])).toEqual([
      ['acceptance_confirmation_receipt:conf-1', 'head'],
      ['open_item:item-1', 4],
      ['open_item:item-2', 12],
      ['permission_mode_change:15', 15],
    ]);
    expect(merged[2]?.summary.outcome).toBe('HANDLED');

    // Trimming a cached window drops 'head' and markers older than the trimmed oldestSeq.
    expect(trimTimelineMarkersForWindow(merged, 10, true).map((m) => m.id)).toEqual([
      'open_item:item-2',
      'permission_mode_change:15',
    ]);
  });

  it('reconstructs permission mode changes from markers and overlays live detail updates by seq', () => {
    const markers = [
      marker('permission_mode_change', '1', 2, '2026-09-13T12:51:00.000Z', {
        title: 'Permission mode changed to plan',
        outcome: 'plan',
        meta: { seq: 1, fromMode: 'default', toMode: 'plan', cause: 'ENGINE_REPORT' },
      }),
      marker('permission_mode_change', '2', 8, '2026-09-13T13:05:00.000Z', {
        title: 'Permission mode changed to auto',
        outcome: 'auto',
        meta: { seq: 2, fromMode: 'plan', toMode: 'auto', cause: 'ENGINE_REPORT' },
      }),
    ];
    const changes = permissionModeChangesFromMarkers(markers, [
      {
        seq: 2,
        fromMode: 'plan',
        toMode: 'auto',
        cause: 'OWNER_PICK',
        client: 'web',
        at: '2026-09-13T13:05:00.000Z',
      },
    ]);
    expect(changes).toEqual([
      {
        seq: 1,
        fromMode: 'default',
        toMode: 'plan',
        cause: 'ENGINE_REPORT',
        client: null,
        at: '2026-09-13T12:51:00.000Z',
      },
      {
        seq: 2,
        fromMode: 'plan',
        toMode: 'auto',
        cause: 'OWNER_PICK',
        client: 'web',
        at: '2026-09-13T13:05:00.000Z',
      },
    ]);
  });

  it('flags only post-baseline live tail markers inside the loaded window for refresh', () => {
    const source = createTimelinePlacementSource({
      markers: [],
      markersSupported: true,
      hasMoreOlder: true,
      conversationCreatedAt: '2026-09-13T12:00:00.000Z',
      fallbackEvents: EVENTS,
    });
    // Pre-window marker (older than seq 1 at 12:50) -> ignored, belongs on an older page.
    placeTimelineMarker(source, 'open_item', 'old-pre-window', {
      at: '2026-09-13T12:30:00.000Z',
      historical: false,
    });
    // Initial mount unplaced marker -> recorded in baseline, does not trigger refresh.
    placeTimelineMarker(source, 'open_item', 'mount-baseline', {
      at: '2026-09-13T13:00:00.000Z',
      historical: false,
    });
    const baseline = new Set([canonicalTimelineMarkerId('open_item', 'mount-baseline')]);
    expect(missingLiveTailMarkersSignature(source, baseline, Date.parse('2026-09-13T15:00:00.000Z'))).toBe('');

    // Post-open live mutation inside the tail window -> triggers refresh signature.
    placeTimelineMarker(source, 'owner_request', 'req-live', {
      at: '2026-09-13T13:25:00.000Z',
      historical: false,
    });
    expect(missingLiveTailMarkersSignature(source, baseline, Date.parse('2026-09-13T15:00:00.000Z'))).toBe(
      'owner_request:req-live',
    );
  });

  it('detects pre-window moments for DecisionRail above carets', () => {
    expect(isPreWindowMoment('2026-09-13T12:00:00.000Z', EVENTS, true)).toBe(true);
    expect(isPreWindowMoment('2026-09-13T13:00:00.000Z', EVENTS, true)).toBe(false);
    expect(isPreWindowMoment('2026-09-13T12:00:00.000Z', EVENTS, false)).toBe(false);
  });
});

describe('the criteria receipts an open conversation draws', () => {
  it('places settled criteria receipts by server marker afterSeq and hydrates local replies', () => {
    const older = settled({ intentId: 'older', decidedAt: '2026-09-13T12:52:00.000Z' });
    const source = createTimelinePlacementSource({
      markers: [
        marker('criteria_decision_receipt', settled().intentId, 3),
        marker('criteria_decision_receipt', 'older', 1, older.decidedAt),
      ],
      markersSupported: true,
      fallbackEvents: EVENTS,
    });
    expect(
      criteriaDecisionReceiptRows(queue([settled(), older]), source, { [settled().intentId]: REPLY }),
    ).toEqual([
      { settled: settled(), reply: REPLY, placement: 3 },
      { settled: older, reply: null, placement: 1 },
    ]);
  });

  it('retains a minimal backward-compatible fallback when an older server omits page.markers', () => {
    expect(criteriaDecisionReceiptRows(queue([settled()]), EVENTS)).toEqual([
      { settled: settled(), reply: null, placement: 2 },
    ]);
    const before = settled({ decidedAt: '2026-09-13T12:00:00.000Z' });
    expect(criteriaDecisionReceiptRows(queue([before]), EVENTS).map((row) => row.placement)).toEqual([
      'head',
    ]);
    expect(criteriaDecisionReceiptRows(queue([]), EVENTS)).toEqual([]);
    expect(criteriaDecisionReceiptRows(undefined, EVENTS)).toEqual([]);
  });
});
