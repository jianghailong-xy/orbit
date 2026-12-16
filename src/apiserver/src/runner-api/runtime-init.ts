import { RunEventType } from '@orbit/shared';

type EventLike = { type: string; payload?: unknown };

/**
 * The runtime session id a runtime reports in its `system` init/resumed event, or
 * null if this batch carries none. Codex, OpenCode and Antigravity (unlike Claude, whose id is
 * seeded at session creation) surface their runtime thread/session id here, so this is how the
 * server learns the runtime actually came up — letting the reaper's startup watchdog
 * distinguish a live-but-slow first turn from a runtime that never initialized. agy's
 * conversation id is the `sessionId` of the init event the runner makes of agy's own `init`
 * (docs/antigravity-runtime-contract.md §2.2).
 */
export function runtimeInitSessionId(events: EventLike[]): string | null {
  for (const e of events) {
    if (e.type !== RunEventType.SYSTEM) continue;
    const p = e.payload as { subtype?: unknown; sessionId?: unknown } | null;
    if (
      p &&
      (p.subtype === 'init' || p.subtype === 'resumed') &&
      typeof p.sessionId === 'string' &&
      p.sessionId.length > 0
    ) {
      return p.sessionId;
    }
  }
  return null;
}

/** The system event a runner emits once the engine took the first prompt of a conversation it seeded from Orbit's
 *  record, for a session moved by handoff (runner session_handoff.go). */
export const SESSION_HANDOFF_SUBTYPE = 'session_handoff';

/**
 * The conversation a session moved by handoff was seeded into, when this batch says the engine took the handoff: the
 * `sessionId` of its `session_handoff` event, the last one's if there are several. Null otherwise, and for one that
 * names no conversation: clearing the flag without the id would leave the next claim neither resuming nor seeding.
 */
export function sessionHandoffSeeded(events: EventLike[]): string | null {
  let seeded: string | null = null;
  for (const e of events) {
    if (e.type !== RunEventType.SYSTEM) continue;
    const p = e.payload as { subtype?: unknown; sessionId?: unknown } | null;
    if (p && p.subtype === SESSION_HANDOFF_SUBTYPE && typeof p.sessionId === 'string' && p.sessionId.length > 0) {
      seeded = p.sessionId;
    }
  }
  return seeded;
}
