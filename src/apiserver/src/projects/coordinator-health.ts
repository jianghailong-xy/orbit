import {
  DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
} from '@orbit/shared';

/**
 * The account-level coordinator liveness window in seconds (`User.preferences.coordinatorLivenessWindowSeconds`),
 * defaulting to 2 hours (`DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS`). Never per-project in LANDING (§8.2, R6).
 */
export function coordinatorLivenessWindowSecondsOf(preferences: unknown): number {
  const raw = (preferences as { coordinatorLivenessWindowSeconds?: unknown } | null | undefined)
    ?.coordinatorLivenessWindowSeconds;
  if (
    typeof raw === 'number'
    && Number.isInteger(raw)
    && raw >= MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS
    && raw <= MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS
  ) {
    return raw;
  }
  return DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS;
}
