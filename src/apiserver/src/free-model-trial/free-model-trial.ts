import type { Prisma } from '@prisma/client';
import type { FreeModelTrialReason } from '@orbit/shared';

import { isLoginEngine, usedRunnerEngines } from '../common/runner-engines';
import { usableProviderScope } from '../providers/custom-provider';
import { LANDING_PROVIDER_SLUG } from '../providers/provider-slug';

/**
 * Whether an owner may be offered the OpenCode free-model trial on one of their runners (project
 * 357kd689yOprR7VGEPNiP's shared contract, "Eligibility"; docs/opencode-free-model-trial-plan.md). Read by
 * GET /api/free-model-trial, and by session create when it is asked for a trial session.
 *
 * Only an owner with no real model is offered it. Anyone with one keeps today's behaviour:
 *   - a login engine signed in on any runner of theirs, the one asked about or another, by its last heartbeat.
 *     Only the CLI's own `auth: yes` counts, for the engine or any one of its accounts, read as Orbit uses them
 *     (usedRunnerEngines): `unknown` is a probe that could not answer, as managed-runner-supply.ts reads it;
 *   - an enabled model key they can run: their own, or for an administrator a shared one too, the rule every
 *     door that resolves a key applies (usableProviderScope). The LANDING row is the platform's, no key;
 *   - an account pool: one they own, or a shared pool they are a person in.
 * Then the runner: OpenCode reported installed there with no installation error (openCodeInstallationError). A managed (Cloud) runner is
 * not offered it at all (managedRunnerOffersTrial).
 *
 * Null when the runner is not the owner's, which the endpoint answers as one that names nothing.
 */
export async function freeModelTrialEligibility(
  db: Pick<Prisma.TransactionClient, 'runner' | 'managedRunner' | 'modelProvider' | 'providerPool' | 'providerPoolPerson' | 'user'>,
  ownerId: string,
  runnerId: string,
): Promise<{ eligible: true; reason: null } | { eligible: false; reason: FreeModelTrialReason } | null> {
  const [runners, managed, key, ownPool, sharedPool] = await Promise.all([
    db.runner.findMany({ where: { ownerId }, select: { id: true, engines: true, accountNames: true, defaultRemoved: true } }),
    db.managedRunner.findUnique({ where: { runnerId }, select: { id: true } }),
    db.modelProvider.findFirst({
      where: { AND: [await usableProviderScope(db, ownerId), { enabled: true, slug: { not: LANDING_PROVIDER_SLUG } }] },
      select: { id: true },
    }),
    db.providerPool.findFirst({ where: { ownerId }, select: { id: true } }),
    db.providerPoolPerson.findFirst({ where: { userId: ownerId }, select: { poolId: true } }),
  ]);
  const runner = runners.find((row) => row.id === runnerId);
  if (!runner) return null;
  const no = (reason: FreeModelTrialReason) => ({ eligible: false as const, reason });

  if (runners.some(hasSignedInEngine)) return no('ENGINE_SIGNED_IN');
  if (key) return no('MODEL_KEY');
  if (ownPool || sharedPool) return no('ACCOUNT_POOL');
  if (managed && !managedRunnerOffersTrial()) return no('MANAGED_RUNNER');
  const openCode = usedRunnerEngines(runner)?.find((entry) => entry.engine === 'opencode');
  if (!openCode?.installed) return no('OPENCODE_NOT_INSTALLED');
  if (openCodeInstallationError(runner.engines)) return no('OPENCODE_INSTALLATION_ERROR');
  return { eligible: true, reason: null };
}

/**
 * Whether the runner's report of OpenCode carries an installation error. Read from the report as stored, because
 * sanitizeRunnerEngines keeps that field for DeepSeek Harness and Cursor CLI alone (as codes, never the words,
 * which name paths on the machine). No runner sends one for OpenCode today; one that does is not a healthy
 * OpenCode. Its first report of an engine is the one that counts, as sanitizeRunnerEngines takes it.
 */
function openCodeInstallationError(engines: unknown): boolean {
  if (!Array.isArray(engines)) return false;
  const reported = engines.find((entry) => (entry as { engine?: unknown } | null)?.engine === 'opencode') as
    | { installationError?: unknown }
    | undefined;
  return typeof reported?.installationError === 'string' && reported.installationError.trim() !== '';
}

/** A login engine on this runner, or one of its accounts, answered `auth: yes` on the last heartbeat. */
function hasSignedInEngine(runner: { engines: unknown; accountNames: unknown; defaultRemoved: unknown }): boolean {
  return (usedRunnerEngines(runner) ?? []).some(
    (entry) => isLoginEngine(entry.engine)
      && (entry.auth === 'yes' || (entry.accounts ?? []).some((account) => account.auth === 'yes')),
  );
}

/**
 * Whether a managed (Orbit Cloud) runner offers the trial. Never, for now: OpenCode's terms need their written
 * approval before Orbit runs their free models for its users, and the owner has not had it. The Cloud switch
 * (ORBIT_OPENCODE_FREE_TRIAL_CLOUD, off by default) is to be read here, and nowhere else.
 */
function managedRunnerOffersTrial(): boolean {
  return false;
}
