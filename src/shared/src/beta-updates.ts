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
