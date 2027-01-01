/** Per-owner "needs you" badge state = the count plus which sessions it covers, so a later
 *  recompute can tell which sessions dropped out and clear their delivered banners. In a team, a
 *  member's `sessions` also hold the ids earlier alerts of theirs may carry (`badgeDiff`'s `waiting`). */
export interface BadgeState {
  badge: number;
  sessions: Set<string>;
}

export interface BadgeDelta {
  badge: number;
  sessions: Set<string>;
  /** Sessions that were needing a reply but no longer are — their banners should be cleared. */
  clearSessions: string[];
  /** Whether anything changed vs. `prev` (the count moved, or a session dropped out). */
  changed: boolean;
}

/** Diff freshly-computed "needs you" session ids against the last state pushed to an owner.
 *  Pure, so the edge cases (a session with several approvals counted once, a session dying with an
 *  orphan approval, no-op status churn, a net-zero swap) are unit-testable without Prisma or APNs.
 *  See docs/cross-platform-badge-sync.md.
 *
 *  `waiting` is every id an alert about what still waits may carry. A team member's alert names a session they
 *  see, and a card in one they do not by the card's own id, so sharing or hiding the session changes the id in
 *  `currentIds` while the alert already on their devices keeps the other. An id of an earlier alert is kept, uncounted,
 *  for as long as it is in `waiting`, and cleared once it is not. */
export function badgeDiff(prev: BadgeState | undefined, currentIds: string[], waiting: readonly string[] = currentIds): BadgeDelta {
  const sessions = new Set(currentIds);
  const badge = sessions.size;
  const prevSessions = prev?.sessions ?? new Set<string>();
  const stillWaiting = new Set(waiting);
  for (const id of prevSessions) if (stillWaiting.has(id)) sessions.add(id);
  const clearSessions = [...prevSessions].filter((id) => !sessions.has(id));
  // No prior state is an implied badge of 0 — so a status event for an owner with nothing pending
  // (the common case) computes 0 → 0 and pushes nothing, instead of a spurious silent badge=0.
  const changed = (prev?.badge ?? 0) !== badge || clearSessions.length > 0;
  return { badge, sessions, clearSessions, changed };
}
