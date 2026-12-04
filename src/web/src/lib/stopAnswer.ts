/**
 * The composer's Stop, between the server accepting it and the turn it stopped being over.
 *
 * The server only files the interrupt, so its answer comes back in milliseconds; the engine's
 * answer can take as long as the runner waits for it (claudeInterruptTimeout, 30 s), typically
 * while the engine is paged back in on a host short of memory. A Stop that re-armed on the
 * server's answer looked like a press that did nothing, and each press after it was filed as
 * another interrupt and drawn as another "⊘ interrupted". So Stop stays "Stopping…" until the
 * session's events say the turn is over, or the ceiling below passes and the press may be made again.
 *
 * The engine's answer (`interrupt`) is not yet the turn being over: its result and the turn's end
 * follow 74–197 ms later (measured, task 358CsOtgQeHYl9ER7b4t7), and until then the session still
 * reads as running, so a Stop re-armed on the answer was offered again and a press there drew its
 * own row. After the answer Stop waits for the turn's end, or for a short grace: a Stop that only
 * ended background work, or reached an engine with no turn of ours, has no turn end to wait for.
 */

/** A little past the runner's own wait, so a Stop it gave up on is answered by its error first. */
export const STOP_ANSWER_CEILING_MS = 35_000;

/** How long Stop waits for the turn's end once the engine has confirmed the stop. */
export const STOP_SETTLE_GRACE_MS = 3_000;

/**
 * Where a Stop pressed when the newest event was `afterSeq` has got to, from the events after it:
 * `settled` once the turn ended or the stop failed, `answered` once the engine confirmed it and the
 * turn's end has not arrived yet, and null while nothing has answered it.
 */
export function stopAnswer(
  events: ReadonlyArray<{ seq: number; type: string }>,
  afterSeq: number,
): 'settled' | 'answered' | null {
  let answered = false;
  for (let i = events.length - 1; i >= 0 && events[i].seq > afterSeq; i--) {
    const type = events[i].type;
    if (type === 'turn_end' || type === 'error') return 'settled';
    if (type === 'interrupt') answered = true;
  }
  return answered ? 'answered' : null;
}
