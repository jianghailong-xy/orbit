import { ConflictException } from '@nestjs/common';
import { AgentProvider, ENGINE_CLI_NAMES, MODEL_UNAVAILABLE, defaultEngineOf, type LoginEngine } from '@orbit/shared';

import { usedRunnerEngines } from '../common/runner-engines';
import { openCodeFreeTrialCloudOn } from '../free-model-trial/free-model-trial-cloud-switch';
import { openCodeInstallationError, ownerModels } from '../free-model-trial/free-model-trial';
import type { PrismaService } from '../prisma/prisma.service';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import { hasOrbitModels } from '../providers/orbit-models-credit';
import { isBuiltinProvider, keyCredential } from '../providers/custom-provider';
import { ADVERTISED_RUNTIMES } from '../runner-api/runner-provider-support';
import { bringsOwnEnvCredential } from '../sessions/engine-signin-preflight';

/**
 * Model supply on a managed runner (docs/managed-runner-design.md, "Provisioning retry wake and
 * sleep" 3 and "Resource admission model supply and isolation"): the runtimes its last heartbeat
 * reported installed and signed in, or else one of its owner's own model keys that a runtime it
 * reported installed can run (`managedKeySupply`). A mounted volume and a heartbeat without either
 * is not READY, and the managed image installs nothing on demand, so an engine the runner does not
 * report ready is one a session cannot start on there.
 *
 * Only the CLI's own `auth: yes` counts as a sign-in: `unknown` is a probe that could not answer, not
 * a sign-in. OpenCode and DeepSeek Harness have no sign-in of their own: they count only for a session
 * that brings its own credential, such as one of the owner's model keys (MANAGED_KEY_RUNTIMES) — and,
 * while the Cloud switch of the free-model trial is on (ORBIT_OPENCODE_FREE_TRIAL_CLOUD, off by default),
 * OpenCode also for a free-trial session (MANAGED_TRIAL_SUPPLY).
 */

/** The runtimes whose own sign-in counts, in the order a first session takes them: Orbit's own default first. */
export const MANAGED_SUPPLY_RUNTIMES: readonly LoginEngine[] = ['claude', 'codex', 'kimi', 'antigravity', 'cursor'];

/** An engine of the managed image: one with a sign-in of its own, or OpenCode and DeepSeek Harness, which have none. */
export type ManagedEngine = LoginEngine | 'opencode' | 'dsh';

/** The runtimes a session bringing its own credential (an owner's model key) can run on: every image engine. */
export const MANAGED_KEY_RUNTIMES: readonly ManagedEngine[] = [...MANAGED_SUPPLY_RUNTIMES, 'opencode', 'dsh'];

/**
 * The engines the managed runner image installs (deploy/managed-runner/image/Dockerfile, pins.json):
 * what a runner that has not reported its engines yet will have. A key whose engine is not among them
 * is one no managed runner can run until its heartbeat says otherwise. Cursor CLI and DeepSeek Harness
 * are in the linux/amd64 image only, which is what channel hosts run.
 */
export const MANAGED_IMAGE_ENGINES: readonly ManagedEngine[] = MANAGED_KEY_RUNTIMES;

/**
 * What READY records as `initialProvider` on a runner whose only supply is the free-model trial: OpenCode, with
 * no sign-in and no key of the owner's (managedTrialSupply). Nothing else records the bare name: a runtime with a
 * sign-in of its own is never OpenCode, and a key is recorded by its slug.
 */
export const MANAGED_TRIAL_SUPPLY = 'opencode';

/** The runner fields this reads — a subset of the Prisma row. */
export interface ManagedSupplyRunner {
  /** Heartbeat-reported per-engine health, stored as sent (RunnerEngineHealth[]). */
  engines: unknown;
  /** The engines whose Default its owner removed from Orbit (`runner.default_removed`): such an engine is
   *  signed in as the accounts that remain are (usedRunnerEngines). Required, so a select that forgets
   *  it does not compile. */
  defaultRemoved: unknown;
  /** What its last heartbeat declared: a runtime the claim needs advertised has to be in it. */
  capabilities?: readonly string[] | null;
}

const ENGINE_LABELS: Record<string, string> = {
  ...ENGINE_CLI_NAMES,
  [AgentProvider.ANTIGRAVITY]: 'Antigravity',
};

/**
 * Whether `runtime` can start a session on this runner by its last report: installed without an
 * installation error, signed in — or bringing a credential of the session's own, or a free-trial
 * session on OpenCode while the Cloud switch is on — and, for a runtime the claim only hands to a
 * runner that advertises it, advertised.
 */
export function managedRuntimeReady(
  runner: ManagedSupplyRunner,
  runtime: string,
  options: { bringsOwnCredentials?: boolean; freeTrial?: boolean } = {},
): boolean {
  const trial = options.freeTrial === true && runtime === MANAGED_TRIAL_SUPPLY && openCodeFreeTrialCloudOn();
  const counted = options.bringsOwnCredentials ? MANAGED_KEY_RUNTIMES : MANAGED_SUPPLY_RUNTIMES;
  if (!trial && !(counted as readonly string[]).includes(runtime)) return false;
  const health = usedRunnerEngines({ engines: runner.engines, accountNames: null, defaultRemoved: runner.defaultRemoved })
    ?.find((engine) => engine.engine === runtime);
  if (!health?.installed || health.installationError) return false;
  // The read above keeps an installation error for DeepSeek Harness and Cursor CLI alone; the trial reads
  // OpenCode's from the report as stored, as the eligibility read does.
  if (trial && openCodeInstallationError(runner.engines)) return false;
  if (health.auth !== 'yes' && !options.bringsOwnCredentials && !trial) return false;
  const advertised = ADVERTISED_RUNTIMES.some(({ provider }) => provider === runtime);
  return !advertised || (runner.capabilities ?? []).includes(`provider:${runtime}`);
}

/**
 * Whether a session on one of the owner's keys, on `engine`, can run on this runner: by its last report
 * (installed, the key bringing its own credential), or — before it has reported anything, or with no
 * runner row read — by the managed image's engines (MANAGED_IMAGE_ENGINES).
 */
export function managedKeyRunnable(runner: ManagedSupplyRunner | null, engine: string): boolean {
  if (runner?.engines == null) return (MANAGED_IMAGE_ENGINES as readonly string[]).includes(engine);
  return managedRuntimeReady(runner, engine, { bringsOwnCredentials: true });
}

/** Every runtime ready on this runner, preferred first; empty when none is or nothing was reported. */
export function managedRuntimeSupply(runner: ManagedSupplyRunner): LoginEngine[] {
  return MANAGED_SUPPLY_RUNTIMES.filter((runtime) => managedRuntimeReady(runner, runtime));
}

/**
 * The free-model trial as a managed runner's supply, or null: MANAGED_TRIAL_SUPPLY while the Cloud switch is on
 * and the runner reports OpenCode ready (installed, without an installation error, advertised). Asked only when
 * the runner has no runtime signed in and no key of the owner's to run, so a real model always comes first. It is
 * supply for a free-trial session alone: any other session there still needs a sign-in or a key
 * (assertManagedFirstSessionRuntime). Off, never: such a runner stays MODEL_UNAVAILABLE, as before the trial.
 */
export function managedTrialSupply(runner: ManagedSupplyRunner): typeof MANAGED_TRIAL_SUPPLY | null {
  return managedRuntimeReady(runner, MANAGED_TRIAL_SUPPLY, { freeTrial: true }) ? MANAGED_TRIAL_SUPPLY : null;
}

/**
 * Orbit's own models as a managed runner's supply (docs/orbit-models-design.md §7), or null: their provider's name once the
 * owner has accepted the free credit, or has the balance pay for them, and the runner reports OpenCode ready. Asked after a sign-in and a key, so a model of the
 * owner's own always comes first, and before the free-model trial.
 */
export async function managedOrbitModelsSupply(
  prisma: Pick<PrismaService, 'orbitModelCredit' | 'billingAccount'>,
  ownerId: string,
  runner: ManagedSupplyRunner,
): Promise<typeof ORBIT_MODELS_PROVIDER_SLUG | null> {
  if (!orbitModelsEnabled() || !managedRuntimeReady(runner, AgentProvider.OPENCODE, { bringsOwnCredentials: true })) return null;
  return !openCodeInstallationError(runner.engines) && (await hasOrbitModels(prisma, ownerId)) ? ORBIT_MODELS_PROVIDER_SLUG : null;
}

/**
 * The model key a managed runner with no runtime signed in is ready with, by the slug a first session
 * names it with, or null. It is the first of its owner's own enabled keys, in the order the owner
 * arranged them (`position`, unset last, then age), whose engine this runner reported installed,
 * without an installation error and advertised where the claim needs it. That engine is the one a
 * session naming only the key starts on. A session on a key brings its own credential, so the engine
 * needs no sign-in of its own.
 *
 * Only the owner's own keys count. Another account's key is not theirs to run, and a shared key (no
 * owner) is an administrator's, dispatchable for administrators only. A disabled key counts for
 * nothing. A key whose slug is also a built-in runtime's name (a configured `kimi` or `dsh`) is passed
 * over: `initial_provider` holds the name alone, which would read as that runtime's own sign-in.
 */
export async function managedKeySupply(
  prisma: Pick<PrismaService, 'modelProvider'>,
  ownerId: string,
  runner: ManagedSupplyRunner,
): Promise<string | null> {
  for (const key of await ownerManagedKeys(prisma, ownerId)) {
    if (managedRuntimeReady(runner, key.engine, { bringsOwnCredentials: true })) return key.slug;
  }
  return null;
}

/**
 * The first of the owner's keys (`ownerManagedKeys`, in their order) that this runner can run
 * (`managedKeyRunnable`), or null: never a key on an engine the runner does not have, whichever key
 * the owner put first.
 */
export function managedFirstSessionKeyOf<K extends { slug: string; engine: ManagedEngine }>(
  keys: readonly K[],
  runner: ManagedSupplyRunner | null,
): K | null {
  return keys.find((key) => managedKeyRunnable(runner, key.engine)) ?? null;
}

/**
 * The key a first session on a managed runner starts on while its runner has not been
 * found ready (no `initialProvider` yet), or null: the first of the owner's own keys that its runner
 * can run (`managedFirstSessionKeyOf`) — by its report, or by the managed image's engines before it has
 * reported any. It is the key READY records when the runner has no runtime of its own signed in, as a
 * brand-new runner has none. A session on it is queued and waits for the runner
 * (`assertManagedFirstSessionRuntime`).
 */
export async function managedFirstSessionKey(
  prisma: Pick<PrismaService, 'modelProvider' | 'runner'>,
  ownerId: string,
  runnerId: string,
): Promise<string | null> {
  const keys = await ownerManagedKeys(prisma, ownerId);
  if (keys.length === 0) return null;
  const runner = await prisma.runner.findUnique({ where: { id: runnerId }, select: { engines: true, defaultRemoved: true, capabilities: true } });
  return managedFirstSessionKeyOf(keys, runner)?.slug ?? null;
}

/**
 * What a first session on a managed runner, sent with nothing named, starts on now — the
 * status's `firstSessionProvider` (docs/managed-runner-design.md, "Server and three client interfaces"),
 * so a client offers that session exactly when this server would take it. Once the runner has been
 * READY it is `initialProvider`, which `lastProviderByWorkspace` answers for a workspace with no
 * history. Before that the default is the owner's first key the runner can run
 * (`managedFirstSessionKey`), and the session is queued on it while the runner has not reported its
 * engines (when the managed image has that key's engine), or taken at once when it reported that key's
 * engine installed; with no such key there is none (`assertManagedFirstSessionRuntime` refuses it
 * MODEL_UNAVAILABLE).
 *
 * `orbitModels` says that such a session starts on Orbit's own models (orbitModelsByDefault), which holds only while the
 * owner has no model of their own. Once they have one, an `initialProvider` of Orbit's models is no answer any more.
 */
export function managedFirstSessionProvider(
  initialProvider: string | null,
  firstKey: { slug: string; engine: ManagedEngine } | null,
  runner: ManagedSupplyRunner | null,
  trialFallback = false,
  orbitModels = false,
): string | null {
  if (orbitModels) return ORBIT_MODELS_PROVIDER_SLUG;
  if (initialProvider && initialProvider !== ORBIT_MODELS_PROVIDER_SLUG) return initialProvider;
  if (initialProvider && runner) {
    const [signedIn] = managedRuntimeSupply(runner);
    if (signedIn) return signedIn;
  }
  if (firstKey && managedKeyRunnable(runner, firstKey.engine)) return firstKey.slug;
  if (trialFallback && openCodeFreeTrialCloudOn() && (runner?.engines == null || managedTrialSupply(runner) !== null)) {
    return MANAGED_TRIAL_SUPPLY;
  }
  return null;
}

/**
 * Whether an unready managed runner (no `initialProvider` yet) should seed the OpenCode free-model trial as its
 * default provider: only while ORBIT_OPENCODE_FREE_TRIAL_CLOUD is on, the owner has no real model anywhere, and
 * the runner either has not reported its engines yet (still preparing; the managed image ships OpenCode) or
 * already reports OpenCode ready.
 */
export async function managedUnreadyTrialDefault(
  prisma: Pick<PrismaService, 'runner' | 'modelProvider' | 'providerPool' | 'user'>,
  ownerId: string,
  runnerId: string,
): Promise<boolean> {
  if (!openCodeFreeTrialCloudOn()) return false;
  if ((await ownerModels(prisma, ownerId)).real) return false;
  const runner = await prisma.runner.findUnique({ where: { id: runnerId }, select: { engines: true, defaultRemoved: true, capabilities: true } });
  return !runner || runner.engines == null || managedTrialSupply(runner) !== null;
}

/**
 * What a READY managed runner recorded for its first session, as it holds now. Orbit's own models were recorded for want of a
 * model of the owner's: once there is one, it is the engine signed in there, else null (their first key, else the floor).
 */
export async function managedInitialProvider(
  prisma: Pick<PrismaService, 'runner'>,
  { runnerId, initialProvider }: { runnerId: string; initialProvider: string | null },
): Promise<string | null> {
  if (initialProvider !== ORBIT_MODELS_PROVIDER_SLUG) return initialProvider;
  const runner = await prisma.runner.findUnique({ where: { id: runnerId }, select: { engines: true, defaultRemoved: true, capabilities: true } });
  return (runner && managedRuntimeSupply(runner)[0]) ?? null;
}

/** The owner's own enabled keys, in the owner's order, that run on a runtime counted as supply, with that runtime. */
export async function ownerManagedKeys(prisma: Pick<PrismaService, 'modelProvider'>, ownerId: string): Promise<Array<{ slug: string; engine: ManagedEngine }>> {
  const keys = await prisma.modelProvider.findMany({
    where: { ownerId, enabled: true },
    orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { slug: true, runtime: true, baseUrl: true, apiKeyEnc: true, presetSlug: true },
  });
  const usable: Array<{ slug: string; engine: ManagedEngine }> = [];
  for (const key of keys) {
    if (isBuiltinProvider(key.slug)) continue;
    const engine = defaultEngineOf(keyCredential(key));
    if (engine && (MANAGED_KEY_RUNTIMES as readonly string[]).includes(engine)) usable.push({ slug: key.slug, engine: engine as ManagedEngine });
  }
  return usable;
}

/**
 * The first session on a managed runner, in whichever of its workspaces, runs on a runtime it has ready,
 * or is refused with MODEL_UNAVAILABLE before anything is created — never started on an engine it
 * does not have, which is what the provider floor (Claude) or a client echoing it would otherwise
 * pick. The default it should start on is the mapping's `initialProvider`, which
 * `lastProviderByWorkspace` already answers for a workspace with no history — and before the runner
 * was ever ready, the owner's own key (`managedFirstSessionKey`), which is queued for the runner
 * rather than refused while it has reported nothing (docs/managed-runner-design.md, "Implementation
 * record: capacity, wake and sleep").
 *
 * "First" is the workspace provider seed's own measure, taken over the runner: no conversation a person
 * opened on that runner yet (task runs, spawned children and conversations an Orbit door opened, a Drive
 * chat among them, do not count). Once there is one, the workspace's history decides, as it does for every
 * workspace, and this is not asked.
 */
export async function assertManagedFirstSessionRuntime(
  prisma: Pick<PrismaService, 'session'>,
  args: {
    runnerId: string;
    /** The built-in runtime that will execute the session (not the provider identity). */
    runtime: string;
    /** A configured provider's key, an account pool member's or a shared pool's: the CLI's own
     *  sign-in is not what runs it. */
    bringsOwnCredentials: boolean;
    /** A free-model trial session: OpenCode counts for it without a credential while the Cloud switch is on
     *  (managedTrialSupply). Any other session is judged as before the trial existed. */
    freeTrial?: boolean;
    workspaceEnv?: unknown;
    runner: ManagedSupplyRunner;
  },
): Promise<void> {
  const ownCredentials = args.bringsOwnCredentials
    || ((MANAGED_SUPPLY_RUNTIMES as readonly string[]).includes(args.runtime)
      && bringsOwnEnvCredential(args.runtime as LoginEngine, args.workspaceEnv));
  if (managedRuntimeReady(args.runner, args.runtime, { bringsOwnCredentials: ownCredentials, freeTrial: args.freeTrial })) return;
  // A runner that has never reported its engines — waiting for capacity, being provisioned, or started
  // and not yet heard from; the heartbeat stores a report, an empty one included, as sent — has not said
  // what it lacks. A session that brings its own credential, such as one of the owner's model keys,
  // needs only its engine there, which the managed image has to install: it is queued, and the runner
  // runs it once it is READY. While the Cloud free-model trial switch is on, a free-trial session on
  // OpenCode queues the same way before the first heartbeat; once a heartbeat reports engines, it falls
  // back strictly to the reported OpenCode state above. One that needs a runtime's own sign-in has none
  // to wait for on a runner nobody could sign in to yet.
  if (ownCredentials && managedKeyRunnable(args.runner, args.runtime)) return;
  if (args.freeTrial === true && args.runtime === MANAGED_TRIAL_SUPPLY && openCodeFreeTrialCloudOn() && args.runner.engines == null) return;
  const ran = await prisma.session.findFirst({
    // `kind` is the seed's own measure (workspace-provider.ts): a LANDING row is not a session a
    // person started, and its provider is the reserved `orbit` slug no engine runs. So is `opened_by`
    // (docs/drive-chat-runs-on-cloud.md S8): a Drive chat, a wiki chat or a coordinator is no person's
    // first session, and does not use up this check.
    where: { assignedRunnerId: args.runnerId, taskId: null, parentSessionId: null, sessionKind: 'CONVERSATION', openedBy: 'PERSON' },
    select: { id: true },
  });
  if (ran) return;
  const ready = managedRuntimeSupply(args.runner).map((runtime) => ENGINE_LABELS[runtime]);
  const asked = ENGINE_LABELS[args.runtime] ?? args.runtime;
  throw new ConflictException({
    code: MODEL_UNAVAILABLE,
    message: ready.length
      ? `${asked} is not installed and signed in on your managed runner, so this first session cannot start there. ` +
        `Start it on ${ready.join(' or ')}.`
      : 'No runtime is installed and signed in on your managed runner yet, so this first session cannot start. ' +
        'Sign one in, or add a model key, from the Machines & models page, then start the session again.',
  });
}
