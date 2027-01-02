import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  AgentProvider,
  OPENCODE_FREE_DEFAULT_MODEL,
  openCodeFreeModel,
  type FreeModelTrialReason,
  type FreeTrialCreateRefusal,
  type LoginEngine,
} from '@orbit/shared';

import { LOGIN_ENGINES, usedRunnerEngines } from '../common/runner-engines';
import { usableProviderScope } from '../providers/custom-provider';
import { COMPATIBILITY_GUARD_SLUGS } from '../providers/providers.service';
import { bringsOwnEnvCredential } from '../sessions/engine-signin-preflight';
import { openCodeFreeTrialCloudOn } from './free-model-trial-cloud-switch';
import { usablePoolScope } from '../providers/usable-pools';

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
 *     door that resolves a key applies (usableProviderScope). The compatibility guard rows the migrations seed among
 *     the shared ones are no key (COMPATIBILITY_GUARD_SLUGS);
 *   - an account pool: one they own, or a shared pool they are a person in.
 * Then the workspace, when one is asked about: an engine credential typed into its environment is a real model too, as
 * the engine sign-in preflight reads it (bringsOwnEnvCredential, any login engine's), so a session there is not moved
 * onto the trial (WORKSPACE_CREDENTIAL).
 * Then the runner: OpenCode reported installed there with no installation error (openCodeInstallationError). A managed (Cloud) runner is
 * offered it only while the Cloud switch is on (ORBIT_OPENCODE_FREE_TRIAL_CLOUD, off by default).
 *
 * Null when the runner is not the owner's, which the endpoint answers as one that names nothing.
 *
 * The workspace default reads the same two halves (ownerModels, trialOnRunner) for every workspace of an owner at
 * once (workspaces/trial-default.ts).
 */
export async function freeModelTrialEligibility(
  db: ModelFactsDb & Pick<Prisma.TransactionClient, 'managedRunner'>,
  ownerId: string,
  runnerId: string,
  /** The environment of the workspace the session would run in (Workspace.env), when there is one. */
  workspace?: { env: unknown },
): Promise<TrialAnswer | null> {
  const [owner, managed] = await Promise.all([
    ownerModels(db, ownerId),
    db.managedRunner.findUnique({ where: { runnerId }, select: { id: true } }),
  ]);
  const runner = owner.runners.find((row) => row.id === runnerId);
  return runner ? trialOnRunner(owner, runner, !!managed, workspace) : null;
}

type ModelFactsDb = Pick<Prisma.TransactionClient, 'runner' | 'modelProvider' | 'providerPool' | 'user'>;

type TrialAnswer = { eligible: true; reason: null } | { eligible: false; reason: FreeModelTrialReason };

/** The owner's runners, and which real model the account itself has, if any: a sign-in, a key or a pool. */
export async function ownerModels(db: ModelFactsDb, ownerId: string) {
  const [runners, key, pool] = await Promise.all([
    db.runner.findMany({ where: { ownerId }, select: { id: true, engines: true, accountNames: true, defaultRemoved: true } }),
    db.modelProvider.findFirst({
      where: { AND: [await usableProviderScope(db, ownerId), { enabled: true, slug: { notIn: COMPATIBILITY_GUARD_SLUGS } }] },
      select: { id: true },
    }),
    db.providerPool.findFirst({ where: usablePoolScope(ownerId), select: { id: true } }),
  ]);
  const real: FreeModelTrialReason | null = runners.some((runner) => signedInEngines(runner).length > 0)
    ? 'ENGINE_SIGNED_IN'
    : key ? 'MODEL_KEY' : pool ? 'ACCOUNT_POOL' : null;
  return { runners, real };
}

export type OwnerModels = Awaited<ReturnType<typeof ownerModels>>;

/** Whether the trial is offered to this owner on one of their runners (freeModelTrialEligibility's rule). */
export function trialOnRunner(
  owner: OwnerModels,
  runner: OwnerModels['runners'][number],
  managed: boolean,
  workspace?: { env: unknown },
  /** Whether a managed runner is one it is offered on: the trial's Cloud switch, unless the caller has a rule of its own. */
  onManaged = openCodeFreeTrialCloudOn(),
): TrialAnswer {
  const no = (reason: FreeModelTrialReason) => ({ eligible: false as const, reason });
  if (owner.real) return no(owner.real);
  if (workspace && workspaceBringsCredential(workspace.env)) return no('WORKSPACE_CREDENTIAL');
  if (managed && !onManaged) return no('MANAGED_RUNNER');
  // A brand-new managed runner before its first heartbeat has not reported its engines yet; the managed image ships
  // OpenCode, so treat it as available while Preparing. Once a heartbeat reports engines (an empty list included),
  // fall back strictly to the reported OpenCode state.
  if (managed && runner.engines == null) return { eligible: true, reason: null };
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
export function openCodeInstallationError(engines: unknown): boolean {
  if (!Array.isArray(engines)) return false;
  const reported = engines.find((entry) => (entry as { engine?: unknown } | null)?.engine === 'opencode') as
    | { installationError?: unknown }
    | undefined;
  return typeof reported?.installationError === 'string' && reported.installationError.trim() !== '';
}

/** The workspace's environment carries a credential some login engine runs on with no sign-in of its own. */
export function workspaceBringsCredential(env: unknown): boolean {
  return LOGIN_ENGINES.some((engine) => bringsOwnEnvCredential(engine, env));
}

/** The login engines this runner, or one of their accounts on it, answered `auth: yes` for on the last heartbeat. */
export function signedInEngines(runner: { engines: unknown; accountNames: unknown; defaultRemoved: unknown }): LoginEngine[] {
  const signedIn = (usedRunnerEngines(runner) ?? []).filter(
    (entry) => entry.auth === 'yes' || (entry.accounts ?? []).some((account) => account.auth === 'yes'),
  ).map((entry) => entry.engine);
  return LOGIN_ENGINES.filter((engine) => signedIn.includes(engine));
}

/** What a POST /sessions asking for a free-model trial session asked for: the pinned model and whether it consents now. */
export interface FreeTrialRequest {
  model: string;
  consent: boolean;
}

/**
 * The trial a session create asks for (CreateSessionDto `freeTrial`, `model`, `freeTrialConsent`), or null when it asks
 * for none. Read before anything is resolved, so a malformed request is a 400 with nothing read or written: the two
 * flags have to be booleans, `engine` and `provider` (when named) OpenCode's, and the model one Orbit offers free
 * (FREE_MODEL_NOT_OFFERED); none named is the default, so a trial session never has a blank model, which OpenCode would
 * run as its own keyless default, big-pickle.
 */
export function readFreeTrialRequest(dto: {
  freeTrial?: unknown;
  freeTrialConsent?: unknown;
  engine?: unknown;
  provider?: unknown;
  model?: unknown;
}): FreeTrialRequest | null {
  if (dto.freeTrial != null && typeof dto.freeTrial !== 'boolean') throw new BadRequestException('freeTrial must be a boolean');
  if (dto.freeTrialConsent != null && typeof dto.freeTrialConsent !== 'boolean') {
    throw new BadRequestException('freeTrialConsent must be a boolean');
  }
  if (dto.freeTrial !== true) {
    if (dto.freeTrialConsent === true) throw new BadRequestException('freeTrialConsent is sent only with freeTrial: true');
    return null;
  }
  for (const field of ['engine', 'provider'] as const) {
    if (dto[field] != null && dto[field] !== AgentProvider.OPENCODE) {
      throw new BadRequestException(`a free-trial session runs on OpenCode: ${field} must be "opencode" or left out`);
    }
  }
  const model = dto.model == null || dto.model === '' ? OPENCODE_FREE_DEFAULT_MODEL : dto.model;
  if (typeof model !== 'string' || !openCodeFreeModel(model)) {
    throw new BadRequestException({
      code: 'FREE_MODEL_NOT_OFFERED',
      message: 'That model is not one of the free models Orbit offers; pick one from the free-model list.',
    } satisfies FreeTrialCreateRefusal);
  }
  return { model, consent: dto.freeTrialConsent === true };
}

/**
 * Whether the trial session asked for may be created, read before anything is written: refused FREE_TRIAL_NOT_ELIGIBLE
 * with the reason freeModelTrialEligibility gives for this owner, this workspace's environment and this runner, then
 * FREE_TRIAL_CONSENT_REQUIRED while the account has not accepted the trial and the request does not accept it now.
 * Answers whether the create has to record the consent, which it does in the transaction that inserts the session.
 */
export async function assertFreeTrialOffered(
  db: Parameters<typeof freeModelTrialEligibility>[0],
  ownerId: string,
  runnerId: string,
  workspace: { env: unknown } | undefined,
  request: FreeTrialRequest,
): Promise<{ recordConsent: boolean }> {
  const [answer, account] = await Promise.all([
    freeModelTrialEligibility(db, ownerId, runnerId, workspace),
    db.user.findUnique({ where: { id: ownerId }, select: { freeModelTrialConsentedAt: true } }),
  ]);
  if (!answer) throw new ForbiddenException('runner not found');
  if (!answer.eligible) {
    throw new ConflictException({
      code: 'FREE_TRIAL_NOT_ELIGIBLE',
      reason: answer.reason,
      message: answer.reason === 'WORKSPACE_CREDENTIAL'
        ? "This workspace's environment carries a model credential, so its sessions run on that, not on the free trial."
        : 'The free-model trial is not offered here.',
    } satisfies FreeTrialCreateRefusal);
  }
  if (account?.freeModelTrialConsentedAt) return { recordConsent: false };
  if (!request.consent) {
    throw new ConflictException({
      code: 'FREE_TRIAL_CONSENT_REQUIRED',
      message: 'Accept the free-model trial first: your messages and code go to OpenCode and the model vendor.',
    } satisfies FreeTrialCreateRefusal);
  }
  return { recordConsent: true };
}
