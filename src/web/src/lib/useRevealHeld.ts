import { useEffect, useLayoutEffect, useState } from 'react';

/** The longest a cold open's conversation waits, once its rows are in, for what it is waiting on. */
export const REVEAL_HOLD_MAX_MS = 800;

/**
 * Whether a cold open's conversation is still held behind its skeleton, its rows laid out but hidden,
 * so that it appears once, whole. Drawn as things landed, a cold open moved several times: a stored
 * window appended to or replaced by what happened since, strips arriving above the composer, pictures
 * growing from their placeholder to their size.
 *
 * Judged once per open of a session: a hold starts only for an open that had nothing cached
 * (`seeding`), and once over it stays over for as long as the session stays open, so nothing that
 * changes later — a first row in an empty session, an aim that clears — hides the conversation
 * again. An open with no rows, or aimed at a place (a record, a card to reveal), is not held. A hold
 * ends when nothing is `pending` any more, or REVEAL_HOLD_MAX_MS after the rows landed.
 */
export function useRevealHeld(v: {
  sessionId: string | null;
  /** This session's transcript is being fetched: nothing of it was cached. */
  seeding: boolean;
  /** This session's rows are in: the transcript is ready to draw. */
  landed: boolean;
  /** Whether a landed open may be held at all: it has rows and does not aim at a place. Read once. */
  eligible: boolean;
  /** What the held conversation is waiting for: its window settling, its pane's late reads, its pictures. */
  pending: boolean;
}): boolean {
  const [hold, setHold] = useState<{ id: string; over: boolean } | null>(null);
  if (hold && hold.id !== v.sessionId) setHold(null); // left: a return is judged afresh
  else if (!hold && v.seeding && v.sessionId) setHold({ id: v.sessionId, over: false });
  const judged = v.landed && !!hold && hold.id === v.sessionId && !hold.over;
  const held = judged && v.eligible;
  const end = (): void => setHold((h) => (h && !h.over ? { ...h, over: true } : h));
  // Not eligible as it lands: not held, and over for good, so turning eligible later holds nothing.
  useLayoutEffect(() => {
    if (judged && !v.eligible) end();
  });
  // Nothing pending: over on the next task, not now. The rows this commit drew start their pictures
  // in effects that run with this one, and the re-render that says so (a microtask) comes first and
  // cancels this.
  useEffect(() => {
    if (!held || v.pending) return;
    const settled = window.setTimeout(end, 0);
    return () => window.clearTimeout(settled);
  }, [held, v.pending]);
  useEffect(() => {
    if (!held) return;
    const cap = window.setTimeout(end, REVEAL_HOLD_MAX_MS);
    return () => window.clearTimeout(cap);
  }, [held]);
  return held;
}
