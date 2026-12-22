import { describe, expect, it } from 'vitest';
import {
  TIMELINE_MARKER_KINDS,
  isTimelineMarkerKind,
  parseTimelineMarkerId,
  timelineMarkerId,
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
});
