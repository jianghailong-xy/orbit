import { describe, expect, it } from 'vitest';
import { uuidToBase62 } from '@orbit/shared';
import {
  MAX_STORED_EVENTS,
  effectiveWrittenRange,
  eventsToPersist,
  isDurableStoredEvent,
  rangeOf,
  sessionsToEvict,
  storageKey,
  storedOlderEdge,
  trimForStorage,
  type StoredEvent,
} from './transcriptStore';

const ev = (seq: number): StoredEvent => ({ seq, type: 'assistant', payload: { text: `#${seq}` } });
const page = (from: number, to: number): StoredEvent[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ev(from + i));

describe('eventsToPersist', () => {
  it('writes everything the first time a session is stored', () => {
    expect(eventsToPersist(page(1, 5), null).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it('writes only what the SSE appended above the stored range', () => {
    expect(eventsToPersist(page(1, 8), { min: 1, max: 5 }).map((e) => e.seq)).toEqual([6, 7, 8]);
  });

  it('writes what "load earlier" prepended below the stored range', () => {
    // The regression this exists for: a high-water mark alone would treat these as already
    // written and silently drop every page the user scrolled back through.
    expect(eventsToPersist(page(1, 8), { min: 5, max: 8 }).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  it('writes both ends when the window grew in both directions at once', () => {
    expect(eventsToPersist(page(1, 10), { min: 4, max: 6 }).map((e) => e.seq)).toEqual([
      1, 2, 3, 7, 8, 9, 10,
    ]);
  });

  it('writes nothing when the window has not moved', () => {
    expect(eventsToPersist(page(3, 7), { min: 3, max: 7 })).toEqual([]);
  });

  it('rewrites a stored event that changed in place, such as a reply a translation was folded into', () => {
    expect(eventsToPersist(page(3, 9), { min: 3, max: 7 }, new Set([5])).map((e) => e.seq)).toEqual([5, 8, 9]);
  });
});

describe('rangeOf', () => {
  it('spans the lowest and highest seq regardless of array order', () => {
    expect(rangeOf([ev(9), ev(2), ev(5)])).toEqual({ min: 2, max: 9 });
  });

  it('is null for an empty window, so the next write persists everything', () => {
    expect(rangeOf([])).toBeNull();
  });
});

describe('trimForStorage', () => {
  it('leaves a window that fits alone, boundary flags untouched', () => {
    const snapshot = { events: page(1, 10), oldestSeq: 1, hasMoreOlder: false };
    expect(trimForStorage(snapshot, 50)).toEqual(snapshot);
  });

  it('keeps the NEWEST events when over the cap', () => {
    const { events } = trimForStorage({ events: page(1, 100), oldestSeq: 1, hasMoreOlder: false }, 10);
    expect(events.map((e) => e.seq)).toEqual([91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
  });

  it('moves the pagination boundary onto what it actually kept', () => {
    // Without this a reload would believe it held the start of the conversation, so "load earlier"
    // would never fetch the events the trim dropped — a hole the user could not scroll past.
    const trimmed = trimForStorage({ events: page(1, 100), oldestSeq: 1, hasMoreOlder: false }, 10);
    expect(trimmed.oldestSeq).toBe(91);
    expect(trimmed.hasMoreOlder).toBe(true);
  });

  it('sorts by seq, so an out-of-order window still trims the right end', () => {
    const snapshot = { events: [ev(3), ev(1), ev(2)], oldestSeq: 1, hasMoreOlder: false };
    expect(trimForStorage(snapshot, 2).events.map((e) => e.seq)).toEqual([2, 3]);
  });

  it('defaults to the documented per-session cap', () => {
    const trimmed = trimForStorage({
      events: page(1, MAX_STORED_EVENTS + 25),
      oldestSeq: 1,
      hasMoreOlder: false,
    });
    expect(trimmed.events).toHaveLength(MAX_STORED_EVENTS);
    expect(trimmed.hasMoreOlder).toBe(true);
  });

  it('drops non-durable seq=0 live events and heals a poisoned oldestSeq=0 boundary', () => {
    const liveRow: StoredEvent = {
      seq: 0,
      type: 'background_output',
      payload: { shellId: 'bg-1', content: 'running' },
    };
    const trimmed = trimForStorage({
      events: [liveRow, ...page(169, 368)],
      oldestSeq: 0,
      hasMoreOlder: false,
    });
    expect(trimmed.events.map((e) => e.seq)).toEqual(page(169, 368).map((e) => e.seq));
    expect(trimmed.oldestSeq).toBe(169);
    expect(trimmed.hasMoreOlder).toBe(true);
  });
});

describe('isDurableStoredEvent', () => {
  it('accepts positive durable seqs and rejects seq<=0, terminal sentinels, and live-only types', () => {
    expect(isDurableStoredEvent(ev(1))).toBe(true);
    expect(isDurableStoredEvent({ seq: 0, type: 'assistant' })).toBe(false);
    expect(isDurableStoredEvent({ seq: -1, type: 'assistant' })).toBe(false);
    expect(isDurableStoredEvent({ seq: Number.MAX_SAFE_INTEGER, type: 'status' })).toBe(false);
    expect(isDurableStoredEvent({ seq: 0, type: 'background_output' })).toBe(false);
    expect(isDurableStoredEvent({ seq: 42, type: 'background_output' })).toBe(false);
    expect(isDurableStoredEvent({ seq: 42, type: 'tool_output' })).toBe(false);
    expect(isDurableStoredEvent({ seq: 42, type: 'task_progress' })).toBe(false);
  });
});

describe('effectiveWrittenRange', () => {
  it('advances min when another tab trimmed older events out of IndexedDB', () => {
    expect(effectiveWrittenRange({ min: 1, max: 368 }, 169)).toEqual({ min: 169, max: 368 });
    expect(
      eventsToPersist(page(1, 369), effectiveWrittenRange({ min: 1, max: 368 }, 169)).map((e) => e.seq),
    ).toEqual([...page(1, 168).map((e) => e.seq), 369]);
  });

  it('keeps tabWritten when disk oldestSeq has not moved past min, and resets when past max', () => {
    expect(effectiveWrittenRange({ min: 51, max: 250 }, 51)).toEqual({ min: 51, max: 250 });
    expect(effectiveWrittenRange({ min: 51, max: 250 }, 1)).toEqual({ min: 51, max: 250 });
    expect(effectiveWrittenRange({ min: 1, max: 200 }, 250)).toBeNull();
    expect(effectiveWrittenRange(null, 51)).toBeNull();
  });
});

describe('storedOlderEdge', () => {
  it('keeps the edge a page recorded', () => {
    expect(storedOlderEdge({ oldestSeq: 35, hasMoreOlder: true }, page(35, 40))).toEqual({ oldestSeq: 35, hasMoreOlder: true });
    expect(storedOlderEdge({ oldestSeq: 1, hasMoreOlder: false }, page(1, 40))).toEqual({ oldestSeq: 1, hasMoreOlder: false });
    // Noise pings at seq 1..4 filtered on the server still record oldestSeq === first (5) with hasMoreOlder: false.
    expect(storedOlderEdge({ oldestSeq: 5, hasMoreOlder: false }, page(5, 40))).toEqual({ oldestSeq: 5, hasMoreOlder: false });
  });
  it('reads a window stored without an edge as possibly having older events above its first row', () => {
    // The owner's session: rows from seq 35 on disk, the edge lost to a replay after a failed tail page.
    expect(storedOlderEdge({ oldestSeq: null, hasMoreOlder: false }, page(35, 634))).toEqual({ oldestSeq: 35, hasMoreOlder: true });
  });
  it('heals a poisoned or cross-tab stale oldestSeq below the earliest stored durable row', () => {
    expect(storedOlderEdge({ oldestSeq: 0, hasMoreOlder: false }, page(169, 368))).toEqual({ oldestSeq: 169, hasMoreOlder: true });
    expect(storedOlderEdge({ oldestSeq: 1, hasMoreOlder: false }, page(169, 368))).toEqual({ oldestSeq: 169, hasMoreOlder: true });
  });
  it('knows nothing is older than a window that starts at the session’s first event', () => {
    expect(storedOlderEdge({ oldestSeq: null, hasMoreOlder: false }, page(1, 12))).toEqual({ oldestSeq: 1, hasMoreOlder: false });
  });
});

describe('sessionsToEvict', () => {
  const rows = [
    { sessionId: 'oldest', lastOpenedAt: 100 },
    { sessionId: 'middle', lastOpenedAt: 200 },
    { sessionId: 'newest', lastOpenedAt: 300 },
  ];

  it('evicts nothing while under the cap', () => {
    expect(sessionsToEvict(rows, 3)).toEqual([]);
    expect(sessionsToEvict(rows, 10)).toEqual([]);
  });

  it('evicts least-recently-opened first, only down to the cap', () => {
    expect(sessionsToEvict(rows, 2)).toEqual(['oldest']);
    expect(sessionsToEvict(rows, 1)).toEqual(['oldest', 'middle']);
  });

  it('does not mutate the caller’s array', () => {
    const input = [...rows];
    sessionsToEvict(input, 1);
    expect(input.map((r) => r.sessionId)).toEqual(['oldest', 'middle', 'newest']);
  });
});

describe('storageKey', () => {
  const uuid = '019fcbf3-0fa8-7f83-9302-46b25389cb16';

  // The whole point: the wire spelling is moving to base62, and a cache keyed by whatever
  // spelling was current when a row was written would orphan every transcript stored before the
  // switch — a silent "slower since the update" with no failing request to find.
  it('keys both spellings of one session to the same row', () => {
    expect(storageKey(uuidToBase62(uuid))).toBe(uuid);
    expect(storageKey(uuid)).toBe(uuid);
  });

  it('normalizes a capitalized UUID, which IndexedDB would otherwise key separately', () => {
    expect(storageKey(uuid.toUpperCase())).toBe(uuid);
  });

  // A miss is survivable; a throw on the boot path is not.
  it('passes an unrecognizable id straight through instead of throwing', () => {
    expect(storageKey('not an id')).toBe('not an id');
    expect(storageKey('')).toBe('');
  });
});
