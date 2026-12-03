/**
 * The composer's Stop, between the server accepting it and the engine answering it.
 *
 * The server only files the interrupt, so its answer comes back in milliseconds; the engine's
 * answer can take as long as the runner waits for it (claudeInterruptTimeout, 30 s), typically
 * while the tool the turn is running gives control back. A Stop that re-armed on the server's
 * answer looked like a press that did nothing, and each press after it was filed as another
 * interrupt and drawn as another "⊘ interrupted". So Stop stays "Stopping…" until the session's
 * events say the engine answered, or the ceiling below passes and the press may be made again.
 */

/** A little past the runner's own wait, so a Stop it gave up on is answered by its error first. */
export const STOP_ANSWER_CEILING_MS = 35_000;

/** Events that settle a Stop: the engine confirmed it, refused it, or the turn ended anyway. */
const STOP_ANSWERS = new Set(['interrupt', 'error', 'turn_end']);

/** Whether an event after `afterSeq` answers a Stop pressed when the newest event was `afterSeq`. */
export function stopAnswered(events: ReadonlyArray<{ seq: number; type: string }>, afterSeq: number): boolean {
  for (let i = events.length - 1; i >= 0 && events[i].seq > afterSeq; i--) {
    if (STOP_ANSWERS.has(events[i].type)) return true;
  }
  return false;
}
