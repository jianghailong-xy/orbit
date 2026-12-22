import { describe, expect, it } from 'vitest';
import {
  TIMELINE_MARKER_KINDS,
  VIEWER_TIMELINE_MARKER_KINDS,
  isTimelineMarkerKind,
  isViewerTimelineMarkerKind,
  parseTimelineMarkerId,
  sanitizeTimelineMarkerForViewer,
  timelineMarkerId,
  type TimelineMarker,
} from './timelineMarkers';

describe('timelineMarkers', () => {
  it('formats and parses canonical marker ids for every kind', () => {
    for (const kind of TIMELINE_MARKER_KINDS) {
      expect(isTimelineMarkerKind(kind)).toBe(true);
      const refId = kind === 'schedule_record'
        ? '35InagWzO4pAsSJpbBEhS:2'
        : kind === 'evidence_decision_receipt'
          ? '35InagWzO4pAsSJpbBEhS@3'
          : '35InagWzO4pAsSJpbBEhS';
      const id = timelineMarkerId(kind, refId);
      expect(parseTimelineMarkerId(id)).toEqual({ kind, refId });
    }
  });

  it('rejects unknown kinds and malformed ids', () => {
    expect(isTimelineMarkerKind('unknown_kind')).toBe(false);
    expect(parseTimelineMarkerId('')).toBeNull();
    expect(parseTimelineMarkerId('criteria_decision_receipt')).toBeNull();
    expect(parseTimelineMarkerId('criteria_decision_receipt:')).toBeNull();
    expect(parseTimelineMarkerId('unknown_kind:abc')).toBeNull();
    expect(parseTimelineMarkerId('criteria_decision_receipt: abc')).toBeNull();
  });

  it('sanitizes viewer markers and excludes owner-only kinds and red-line fields', () => {
    expect(VIEWER_TIMELINE_MARKER_KINDS).toContain('closed_question');
    expect(VIEWER_TIMELINE_MARKER_KINDS).toContain('project_ruling');
    expect(VIEWER_TIMELINE_MARKER_KINDS).toContain('permission_mode_change');
    expect(VIEWER_TIMELINE_MARKER_KINDS).toContain('promotion_receipt');
    expect(isViewerTimelineMarkerKind('owner_request')).toBe(false);
    expect(isViewerTimelineMarkerKind('open_item')).toBe(false);
    expect(isViewerTimelineMarkerKind('crossing_batch')).toBe(false);
    expect(isViewerTimelineMarkerKind('schedule_card')).toBe(false);

    const dirty = {
      id: 'promotion_receipt:35InagWzO4pAsSJpbBEhS',
      kind: 'promotion_receipt',
      refId: '35InagWzO4pAsSJpbBEhS',
      at: '2026-12-22T01:00:00.000Z',
      afterSeq: 5,
      commitToken: 'secret-commit-token',
      summary: {
        title: 'Merged into main',
        outcome: 'MERGED',
        detail: 'abc1234',
        live: true,
        meta: {
          upstreamRef: 'main',
          commitsAhead: 2,
          filesChanged: 4,
          assignee: 'OWNER',
          commitToken: 'nested-secret',
        },
      },
    } as unknown as TimelineMarker;

    const clean = sanitizeTimelineMarkerForViewer(dirty);
    expect(clean).toEqual({
      id: 'promotion_receipt:35InagWzO4pAsSJpbBEhS',
      kind: 'promotion_receipt',
      refId: '35InagWzO4pAsSJpbBEhS',
      at: '2026-12-22T01:00:00.000Z',
      afterSeq: 5,
      summary: {
        title: 'Merged into main',
        outcome: 'MERGED',
        detail: 'abc1234',
        meta: {
          commitsAhead: 2,
          filesChanged: 4,
        },
      },
    });
    expect(JSON.stringify(clean)).not.toContain('commitToken');
    expect(JSON.stringify(clean)).not.toContain('upstreamRef');
    expect(JSON.stringify(clean)).not.toContain('assignee');

    expect(
      sanitizeTimelineMarkerForViewer({
        id: 'owner_request:35InagWzO4pAsSJpbBEhS',
        kind: 'owner_request',
        refId: '35InagWzO4pAsSJpbBEhS',
        at: '2026-12-22T01:00:00.000Z',
        afterSeq: 5,
        summary: { title: 'Provide API key', live: true },
      }),
    ).toBeNull();
  });
});
