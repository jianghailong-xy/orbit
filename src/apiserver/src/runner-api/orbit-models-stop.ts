import {
  ORBIT_MODELS_FREE_REFUSALS, ORBIT_MODELS_STOP_MESSAGES, orbitModelsStopCode, RunEventType, RunFailureKind,
  type NormalizedRunEvent, type OrbitModelsStopCode,
} from '@orbit/shared';
import { ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';

/**
 * A turn on Orbit's own models that the free credit or the day's limit stopped (docs/orbit-models-design.md §7). The gateway
 * refuses the request with a code; OpenCode passes on its sentence alone, so the code is read back from the turn's error, and
 * only in a session on Orbit models, whose errors are the gateway's.
 */
export function orbitModelsStopOf(session: { provider: string }, error: string | null | undefined): OrbitModelsStopCode | null {
  return session.provider === ORBIT_MODELS_PROVIDER_SLUG ? orbitModelsStopCode(error) : null;
}

/**
 * What such a turn's end is recorded with in place of what the runner sent: a spent limit in the gateway's own words, so the
 * run counts against neither its task nor its model (common/run-not-counted.ts).
 */
export function orbitModelsStopFailure(code: OrbitModelsStopCode): { failure: { kind: RunFailureKind; said: string } } {
  return { failure: { kind: RunFailureKind.USAGE_LIMIT, said: ORBIT_MODELS_STOP_MESSAGES[code] } };
}

/** Puts the code on such a turn's error event, for the clients to draw what to do next. An event that carries one keeps it. */
export function markOrbitModelsStops(events: NormalizedRunEvent[], session: { provider: string }): void {
  if (session.provider !== ORBIT_MODELS_PROVIDER_SLUG) return;
  for (const event of events) {
    if (event.type !== RunEventType.ERROR || event.payload.code !== undefined) continue;
    const { message } = event.payload;
    const code = typeof message === 'string' ? orbitModelsStopCode(message) : null;
    if (code) event.payload = { ...event.payload, code };
  }
}

export const ORBIT_MODELS_STOP_CODES: OrbitModelsStopCode[] = Object.values(ORBIT_MODELS_FREE_REFUSALS);

/** Whether a run was recorded as stopped by Orbit models: its task waits with the reason (tasks/orbit-models-hold.ts) and has not failed. */
export function isOrbitModelsStopCode(code: string | null | undefined): code is OrbitModelsStopCode {
  return (ORBIT_MODELS_STOP_CODES as readonly (string | null | undefined)[]).includes(code);
}
