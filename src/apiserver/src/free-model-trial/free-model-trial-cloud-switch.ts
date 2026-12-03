/**
 * The Orbit Cloud switch of the OpenCode free-model trial (docs/configuration.md, "Managed runners"):
 *
 *   ORBIT_OPENCODE_FREE_TRIAL_CLOUD absent, empty, `false` or anything else   off
 *   ORBIT_OPENCODE_FREE_TRIAL_CLOUD=true                                      on
 *
 * Compared after trimming and lowercasing; only `true` is on, so an unreadable value can only mean off.
 * Off, a managed runner is never offered the trial (freeModelTrialEligibility) and OpenCode is no model supply
 * there (managed-runner-supply.ts), exactly as before the trial existed. On, a managed runner with only OpenCode
 * reaches READY, and OpenCode counts there for a free-trial session alone.
 *
 * OpenCode's terms need their written approval before Orbit Cloud runs their free models for its users, so it
 * ships off and no deployment, Compose file or .env turns it on until that approval is in hand (owner rule: an
 * upgrade never turns a feature on). Read from the process environment, which a running server does not change:
 * a change takes effect on restart.
 */
export const OPENCODE_FREE_TRIAL_CLOUD_ENV = 'ORBIT_OPENCODE_FREE_TRIAL_CLOUD';

export function openCodeFreeTrialCloudOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[OPENCODE_FREE_TRIAL_CLOUD_ENV] ?? '').trim().toLowerCase() === 'true';
}
