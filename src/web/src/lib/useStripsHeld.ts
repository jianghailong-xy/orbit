import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

/** The longest the strips above the composer wait for each other. */
export const STRIPS_HOLD_MAX_MS = 3_000;

/**
 * Whether the strips docked above the composer (Watching, Background, Tasks, Agents, Sandboxes, the
 * branch bar) are still held back, so that they appear together. Each is drawn from a read of its
 * own, and each one that arrived by itself made the conversation above it shorter once more.
 *
 * Held from the open of a session until every one of `reads` has answered, or failed, and `ready`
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
      return !!state && (state.data !== undefined || state.errorUpdateCount > 0);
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
