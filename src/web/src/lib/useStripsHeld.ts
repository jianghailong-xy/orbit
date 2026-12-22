import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

/** How long a session's strip reads are kept once it is left: a return finds them held, as it finds its
 *  transcript, and draws both in its first frame. */
export const STRIPS_KEEP_MS = 60 * 60_000;

/** The longest the strips above the composer, and the conversation with them, wait for each other. */
export const STRIPS_HOLD_MAX_MS = 3_000;

/**
 * Whether the strips docked above the composer (Watching, Background, Tasks, Agents, Sandboxes, the
 * branch bar) are still held back, so that they appear together. Each is drawn from a read of its
 * own, and each one that arrived by itself made the conversation above it shorter once more.
 *
 * Held from the open of a session until every one of `reads` has answered, or failed once, and `ready`
 * says the rest has; at most STRIPS_HOLD_MAX_MS. Told in the render itself, so a session whose reads
 * are all held in the cache draws its strips in its first frame. Once shown they stay shown for as
 * long as the session stays open.
 */
export function useStripsHeld(v: {
  /** The open session, or null when none that has strips is. */
  sessionId: string | null;
  reads: readonly QueryKey[];
  /** What the strips draw from outside the query cache is in. */
  ready: boolean;
}): boolean {
  const client = useQueryClient();
  const [shownFor, setShownFor] = useState<string | null>(null);
  const waiting = v.sessionId !== null && shownFor !== v.sessionId;
  const subscribe = useCallback(
    (changed: () => void) => (waiting ? client.getQueryCache().subscribe(changed) : () => undefined),
    [client, waiting],
  );
  const answered = useSyncExternalStore(subscribe, () =>
    !waiting || v.reads.every((key) => {
      const state = client.getQueryState(key);
      return !!state && (state.data !== undefined || state.errorUpdateCount > 0
        || state.fetchFailureCount > 0 || state.fetchStatus === 'paused');
    }),
  );
  const held = waiting && !(answered && v.ready);
  if (shownFor !== v.sessionId && !held) setShownFor(v.sessionId);
  useEffect(() => {
    if (!held) return;
    const cap = window.setTimeout(() => setShownFor(v.sessionId), STRIPS_HOLD_MAX_MS);
    return () => window.clearTimeout(cap);
  }, [held, v.sessionId]);
  return held;
}

/**
 * Whether a landed conversation waits behind its skeleton for the strips, so the two are drawn in one
 * frame however the session was opened. One that landed with no rows is not covered, nor is it when its
 * first row comes: a conversation on screen is never taken away again.
 */
export function useWaitsForStrips(v: {
  sessionId: string | null;
  landed: boolean;
  hasRows: boolean;
  stripsHeld: boolean;
}): boolean {
  const [shownFor, setShownFor] = useState<string | null>(null);
  if (shownFor !== null && shownFor !== v.sessionId) setShownFor(null); // left: a return is judged afresh
  const waits = v.landed && v.hasRows && v.stripsHeld && shownFor !== v.sessionId;
  useLayoutEffect(() => {
    if (v.landed && !waits) setShownFor(v.sessionId);
  }, [v.landed, v.sessionId, waits]);
  return waits;
}
