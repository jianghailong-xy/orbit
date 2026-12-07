import {
  AgentProvider,
  FREE_MODEL_UNAVAILABLE,
  isOpenCodeFreeModelFailure,
  RunEventType,
  type NormalizedRunEvent,
} from '@orbit/shared';

/**
 * Marks the error event of a turn an OpenCode free model failed FREE_MODEL_UNAVAILABLE, with the model, as the
 * runner does (runner-go opencode_free_models.go) — for a runner too old to. Without the code the clients draw
 * OpenCode's own words ("Unexpected server error. Check server logs for details.") rather than their line and the
 * next free model to try: what Orbit Cloud's runner, on a release cut before that runner code, showed on
 * 2026-12-03. The model is the session's, which its claim wrote before the turn ran. An event that already carries
 * a code keeps it.
 */
export function markFreeModelFailures(
  events: NormalizedRunEvent[],
  session: { engine: string | null; provider: string; model: string | null },
): void {
  if ((session.engine ?? session.provider) !== AgentProvider.OPENCODE) return;
  for (const event of events) {
    if (event.type !== RunEventType.ERROR || event.payload.code !== undefined) continue;
    const message = event.payload.message;
    if (typeof message !== 'string' || !isOpenCodeFreeModelFailure(session.model, message)) continue;
    event.payload = { ...event.payload, code: FREE_MODEL_UNAVAILABLE, model: session.model };
  }
}
