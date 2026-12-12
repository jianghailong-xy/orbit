/**
 * Beta updates (Settings › General › Updates, design docs/runner-beta-updates-design.md): an account-wide
 * policy. By default an account takes no beta releases; only an account that turns this on gets betas of its
 * runners (self-managed and Orbit Cloud) and of the Mac app.
 *
 *  - `GET /users/me` → `preferences.acceptBetaUpdates`. Absent means OFF; only `true` turns it on.
 *  - `PATCH /users/me/preferences` with `{ acceptBetaUpdates? }`.
 */

/** The key of `User.preferences` (UserPreferences) this feature owns. */
export interface BetaUpdatesPreferences {
  /** Absent = off. */
  acceptBetaUpdates?: boolean;
}

/**
 * Present on a self-managed runner's status (`GET /runners`, `GET /runners/:id`) when Beta updates is off
 * and the server holds the runner back from a newer beta release published at `/dl`
 * (docs/runner-beta-updates-design.md §2). Absent for Orbit Cloud (managed) runners, when Beta updates is
 * on, when the runner is already at or ahead of `latest`, or when no beta is held back.
 */
export interface RunnerBetaHeld {
  latest: string;
}

/**
 * Whether `preferences` (User.preferences) opts the account into beta updates.
 * Absent, null, false, or any non-boolean value reads as off; only boolean `true` turns it on.
 */
export function acceptsBetaUpdates(preferences: unknown): boolean {
  return (
    !!preferences &&
    typeof preferences === 'object' &&
    !Array.isArray(preferences) &&
    (preferences as Record<string, unknown>).acceptBetaUpdates === true
  );
}
