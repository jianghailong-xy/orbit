import { Prisma, TaskEvidenceDecisionValue, TaskVerdict } from '@prisma/client';
import { RELEASE_FAILURE_SELECT, releaseWasFailure } from '../common/session-release';
import {
  AgentProvider,
  ORBIT_MODELS,
  PermissionMode,
  accountCapWindows,
  cursorUsageRead,
  isEngine,
  longBuckets,
  runnerCatalogRow,
  quotaExpiry,
  quotaNearLimit,
  spentPlanUsage,
  withEnginePlanUsage,
  type AccountEngine,
  type PlanUsage,
  type PlanUsageSnapshot,
  type PlanUsageWindow,
  type RunnerEngineAccount,
  type RunnerModelCatalog,
} from '@orbit/shared';
import { runnerAccountPausedUntil } from '../common/account-pause';
import { runNotCounted } from '../common/run-not-counted';
import { routingHealthIndex } from '../providers/account-health.service';
import { runnerSubjectAccount, subjectKey } from '../providers/account-health';
import { runnerWithHealth } from '../providers/account-health-blocked';
import { isLoginEngine, sanitizeRunnerEngines, usedRunnerEngines } from '../common/runner-engines';
import { modelRoutingEnabled, optimizeForOf } from '../common/model-routing-switch';
import { personOf } from '../auth/work-people';
import { firstRuntimeCatalogModel, sanitizeRuntimeDefaultModels } from '../common/runtime-model';
import { normalizeEffortForProvider } from '../common/runtime-provider';
import type { PrismaService } from '../prisma/prisma.service';
import { CONTINUED_ON_ORBIT_MODELS, subagentRouteInput } from '../runner-api/subagent-route';
import {
  defaultDeepSeekKey,
  resolvedCredentialEngines,
  taskPinCredential,
  type ResolvedCredential,
} from '../providers/engine-provider';
import { sessionEngine, sessionEnginesOf } from '../providers/session-engine';
import { ACCOUNT_CHOICE, DEFAULT_ACCOUNT } from '../providers/account';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import { continuesOnOrbitModels } from '../providers/orbit-models-credit';
import { loginsFor, RUNNER_LOGINS } from '../providers/runner-logins';
import { automaticAccount, runAccount, workspaceLeavesAccountToOrbit, type WorkspaceAccountChoices } from '../providers/plan-usage-accounts';
import { followsRuntimeCatalog } from '../providers/preset-overlay';
import { engineLogin, type EngineLogin } from '../sessions/engine-signin-preflight';
import { LEGACY_STATUS_SELECT, legacySessionStatus } from '../sessions/session-legacy-words';
import { blockedRunnerRegion } from '../runners/runner-region';
import { taskBindingRunner, taskBindingSelect } from './task-workspace-machine';
import type { SeedMachine } from '../workspaces/workspace-provider';
import { taskRunSeed } from '../workspaces/start-anchor';
import { runnersIn } from '../runners/added-runner';
import { RUNNER_BEATS } from '../runners/runner-presence';
import { orbitModelsTaskHold } from './orbit-models-hold';
import { readExecutableAcceptanceOutcome } from './executable-acceptance-round';
import {
  MODEL_ROUTING_LEVELS,
  MODEL_ROUTING_POLICY_VERSION,
  baselineHealth,
  exploreCellKey,
  priorLevel,
  routedTierSource,
  routeTaskRun,
  quotaRanOut,
  subagentCandidateRefusal,
  type TierTrialRuns,
  type ModelRoutingEngineState,
  type ModelRoutingHold,
  type ModelRoutingInput,
  type ModelRoutingLevel,
  type ModelRoutingRun,
  type ModelRoutingTrialArm,
  type RoutingHealthEntry,
} from './model-routing';
import type { TaskRunRoute } from './task-run-receipt';

/**
 * Everything a dispatch reads to route a fresh run (docs/model-routing-design.md §8.1), in the lease
 * and outside any transaction, and none of it over the network: the router itself is pure.
 *
 * Per Agent, per runner and per account, each read once — a bulk Run routes many tasks against the
 * same few of them (§8.2). `now` is the instant a runner's report is judged at (§6).
 */
export function taskRouteReads(prisma: PrismaService, ownerId: string, now: Date = new Date()) {
  const cached = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    if (!cached.has(key)) cached.set(key, read());
    return cached.get(key) as Promise<T>;
  };
  return {
    prisma,
    ownerId,
    now,
    /** Whose preferences route the work: its responsible person's (auth/work-people.ts), else the account's own user. */
    owner: (responsibleId: string | null) => once(`owner:${responsibleId ?? ownerId}`, () => prisma.user.findUnique({
      where: { id: responsibleId ?? ownerId },
      select: { preferences: true },
    })),
    workspace: (id: string) => once(`workspace:${id}`, async () => {
      const row = await prisma.workspace.findFirst({
        where: { id, ownerId },
        select: {
          ...taskBindingSelect(), effort: true,
          env: true, codexAccount: true, claudeAccount: true, kimiAccount: true, antigravityAccount: true, cursorAccount: true,
        },
      });
      return row && { ...row, runnerId: taskBindingRunner(row) };
    }),
    /** What an unpinned run of this task starts on: its project's coordinator, else its workspace's
     *  seed (start-anchor.ts) — the baseline routing starts from (model-routing-design.md §2). */
    seed: (workspaceId: string, taskId?: string | null, machine?: SeedMachine) => once(
      `seed:${workspaceId}:${taskId ?? ''}:${machine?.runnerId ?? ''}`,
      () => taskRunSeed(prisma, taskId, workspaceId, machine),
    ),
    /** The runner as the work of the one who asks for it may use it: with their logins alone (providers/runner-logins.ts). */
    runner: async (id: string, requestedById: string | null) => {
      const runner = await once(`runner:${id}`, () => prisma.runner.findFirst({
        where: { id, ...runnersIn(ownerId) },
        select: {
          id: true, modelCatalog: true, runtimeDefaultModels: true, planUsage: true,
          name: true, displayName: true, status: true, ...RUNNER_BEATS, engines: true, accountNames: true,
          accountPauses: true, defaultRemoved: true, ...RUNNER_LOGINS,
          // The Claude region check's verdict, which rules Claude's own sign-in out as a sign-out does (engineState).
          capabilities: true, region: true,
        },
      }));
      return runner && loginsFor(runner, { ownerId, requestedById });
    },
    engine: (provider: string, providerBuiltin: boolean | null) => once(
      `engine:${provider}:${providerBuiltin}`,
      () => routeEngine(prisma, ownerId, provider, providerBuiltin),
    ),
    deepSeekKey: () => once('deepseek-key', () => defaultDeepSeekKey(prisma, ownerId)),
    /** The server's Adaptive tiers switch and, under it, its Tier trials and Own-tier exploration switches
     *  (docs/model-tier-adaptive-design.md §7.1): each on until the row says otherwise. */
    adaptive: () => once('adaptive', async () => {
      const state = await prisma.modelTierAdaptiveState.findUnique({
        where: { id: 1 }, select: { enabled: true, tierTrials: true, exploration: true },
      });
      const enabled = state?.enabled !== false;
      return { enabled, tierTrials: enabled && state?.tierTrials !== false, exploration: enabled && state?.exploration !== false };
    }),
    /**
     * The caps' counts of one row on trial (§6.5): its trial runs of the last 24 hours, and of its open episode (at
     * the tier tried, since it began). Every owner's runs count, because the caps are the row's. Read, not locked:
     * two dispatches at the same instant can pass a cap by one.
     */
    trialRuns: (rowId: string, tier: ModelRoutingLevel, startedAt: Date) => once(
      `trial-runs:${rowId}:${tier}:${startedAt.getTime()}`,
      async () => {
        const where = { trialArm: 'trial', trialRowId: rowId };
        const day = await prisma.taskRouteDecision.count({
          where: { ...where, createdAt: { gt: new Date(now.getTime() - 24 * 3_600_000) } },
        });
        const episode = await prisma.taskRouteDecision.count({
          where: { ...where, level: tier, createdAt: { gte: startedAt } },
        });
        return { day, episode };
      },
    ),
    /** The trial runs this set of reads has given out since those counts, task → row: a batch counts its own. */
    trialPicks: () => once('trial-picks', async () => new Map<string, string>()),
    /**
     * The daily cap's count (§6.8, §6.11): the exploration runs each cell has started in the last 24 hours, by
     * exploreCellKey, and the picks this set of reads has made since, by task, so a batch counts its own. Every
     * owner's runs count, because the cap is the cell's. Read, not locked: two dispatches at the same instant can
     * pass it by one.
     */
    exploreRuns: () => once('explore-runs', async () => {
      const rows = await prisma.taskRouteDecision.groupBy({
        by: ['trialRowId', 'level'],
        where: { trialArm: 'explore', trialRowId: { not: null }, createdAt: { gt: new Date(now.getTime() - 24 * 3_600_000) } },
        _count: { _all: true },
      });
      const recorded = new Map<string, number>();
      for (const row of rows) {
        const level = MODEL_ROUTING_LEVELS.find((entry) => entry === row.level);
        if (row.trialRowId && level) recorded.set(exploreCellKey(row.trialRowId, level), row._count._all);
      }
      return { recorded, picked: new Map<string, string>() };
    }),
    /**
     * The hourly cap's count (docs/model-routing-design.md §6.1): the owner's eligible first runs of the last hour
     * (features.quotaPaceEligible), sent to a subscription behind pace or kept, and by account the ones that were sent
     * (features.quotaPace.subject), counted from their decisions, which are written when the run is assigned: a run
     * still running counts as much as one that ended. And the eligible runs this set of reads has routed since, by
     * task, with the account each was sent to or null, so a batch counts its own. Read, not locked.
     */
    paceRuns: () => once('pace-runs', async () => {
      const rows = await prisma.$queryRaw<Array<{ subject: string | null; runs: number }>>`
        SELECT "features"->'quotaPace'->>'subject' AS "subject", count(*)::int AS "runs"
          FROM "task_route_decision"
         WHERE "owner_id" = ${ownerId}::uuid AND "created_at" > ${new Date(now.getTime() - 3_600_000)}
           AND "features"->'quotaPaceEligible' IS NOT NULL
         GROUP BY 1`;
      let eligible = 0;
      const recorded = new Map<string, number>();
      for (const row of rows) {
        eligible += row.runs;
        if (row.subject) recorded.set(row.subject, row.runs);
      }
      return { eligible, recorded, picked: new Map<string, string | null>() };
    }),
    /** The owner's live account health by subject key (docs/routing-account-health-design.md §7.1): one batched read. */
    health: () => once('health', () => routingHealthIndex(prisma, ownerId, now)),
  };
}

/** The health index with one account's due trial read as being tried by another run: a dispatch that lost its claim
 *  routes again with that account excluded (§6.5). */
export function withTrialHeld(index: ReadonlyMap<string, RoutingHealthEntry[]>, subject: string): Map<string, RoutingHealthEntry[]> {
  const next = new Map(index);
  const entries = next.get(subject);
  if (entries) next.set(subject, entries.map((entry) => (entry.model === null && entry.state === 'trial-due' ? { ...entry, state: 'trial-running' } : entry)));
  return next;
}

export type TaskRouteReads = ReturnType<typeof taskRouteReads>;

/**
 * What a slug names (engine-provider.ts), read without refusing anything: a pin or a seed may name a key
 * disabled since, which still says which engines it runs on. `providerBuiltin` is a seed's — a configured
 * `kimi` or `dsh` stays configured, and is nothing once it is gone — and null for a task pin, which has
 * none.
 */
async function routeCredential(
  prisma: PrismaService,
  ownerId: string,
  provider: string,
  providerBuiltin: boolean | null,
): Promise<ResolvedCredential | null> {
  const keyword = provider === AgentProvider.KIMI || provider === AgentProvider.DSH;
  if (keyword && providerBuiltin === true) {
    return provider === AgentProvider.KIMI ? { kind: 'login', engine: AgentProvider.KIMI } : { kind: 'legacy-dsh' };
  }
  const credential = await taskPinCredential(prisma, ownerId, provider);
  // A configured identity under a keyword that is gone names nothing: never the built-in engine.
  if (keyword && providerBuiltin === false && (credential?.kind === 'login' || credential?.kind === 'legacy-dsh')) return null;
  return credential;
}

/**
 * Whether a run on `engine` with `credential` has a model space of its own rather than the engine's
 * runner-reported one, which is the only space a tier table describes (§4.3, docs/provider-engine-
 * contract.md §2.2): a key on Claude Code or OpenCode — unless its vendor IS that engine's own endpoint
 * (followsRuntimeCatalog), on that engine — Orbit's own models, and a credential nobody can resolve, which is not routed at
 * all. DeepSeek Harness reads its runtime catalogue on whatever DeepSeek key it spends.
 */
export function ownModelSpace(credential: ResolvedCredential | null, engine: string): boolean {
  if (!credential || credential.kind === 'orbit-models') return true;
  if (engine === AgentProvider.DSH || credential.kind !== 'key') return false;
  const native = resolvedCredentialEngines(credential)[0];
  return native !== engine || credential.row.runtime === AgentProvider.DSH || !followsRuntimeCatalog(credential.row);
}

/**
 * Which engine a credential runs on when nothing else is named, and whether its models there are that
 * engine's own (§4.3). A slug nobody can resolve has no model space anybody can describe, so it has no
 * tier table either, and names no engine of its own: it is never read as the slug itself.
 */
async function routeEngine(
  prisma: PrismaService,
  ownerId: string,
  provider: string,
  providerBuiltin: boolean | null,
): Promise<{ credential: ResolvedCredential | null; engines: AgentProvider[]; runtime: string; hasOwnModelSpace: boolean }> {
  const credential = await routeCredential(prisma, ownerId, provider, providerBuiltin);
  const engines = credential ? resolvedCredentialEngines(credential) : [];
  const runtime = (credential?.kind === 'key' && credential.alias ? credential.alias.engine : engines[0])
    ?? AgentProvider.CLAUDE;
  return { credential, engines, runtime, hasOwnModelSpace: ownModelSpace(credential, runtime) };
}

/**
 * The engine and credential a run of this task starts on (docs/provider-engine-contract.md §1.2, §4.4):
 * its pins — both, an engine alone on that engine's own credential, a provider alone on the engine it
 * runs on by default — else the Agent's seed, re-checked as a new session re-checks it.
 */
async function routeBaseline(
  reads: TaskRouteReads,
  task: { id?: string; engine?: string | null; provider?: string | null },
  workspaceId: string,
  machine?: SeedMachine,
) {
  const pinnedEngine = isEngine(task.engine) ? task.engine : null;
  const pinnedProvider = task.provider ?? null;
  let provider: string;
  let providerBuiltin: boolean | null = null;
  let providerSource: 'task-pin' | 'engine-pin' | 'agent-seed';
  let seedEngine: AgentProvider | null = null;
  let seedModel: string | null = null;
  if (pinnedProvider) {
    provider = pinnedProvider;
    providerSource = 'task-pin';
  } else if (pinnedEngine) {
    // An engine pinned alone runs on that engine's own credential: its sign-in, OpenCode's own config,
    // or DeepSeek Harness's default DeepSeek key.
    provider = pinnedEngine === AgentProvider.DSH
      ? (await reads.deepSeekKey())?.slug ?? pinnedEngine
      : pinnedEngine;
    providerSource = 'engine-pin';
  } else {
    const seed = await reads.seed(workspaceId, task.id, machine);
    provider = seed.provider;
    providerBuiltin = seed.providerBuiltin;
    seedEngine = seed.engine;
    seedModel = seed.anchor?.inheritModel ? (seed.model ?? null) : null;
    providerSource = 'agent-seed';
  }
  const { credential, engines, runtime } = await reads.engine(provider, providerBuiltin);
  const engine: string = pinnedEngine
    ?? (seedEngine && engines.includes(seedEngine) ? seedEngine : null)
    ?? (credential ? runtime : seedEngine)
    ?? AgentProvider.CLAUDE;
  return {
    engine,
    engineSource: pinnedEngine ? 'task-pin' : providerSource === 'task-pin' ? 'provider-pin' : 'agent-seed',
    provider,
    providerSource,
    seedModel,
    /** Every engine the baseline credential runs on: where a route may take it along (§4.4). */
    engines,
    credential,
  };
}

/**
 * The baseline a run of this task starts on (routeBaseline), and its runner.
 *
 * The reads here and in `planTaskRunRoute` are awaited one at a time on purpose: one that failed
 * while the others were still in flight would leave their rejections unhandled.
 */
async function routeEnvironment(
  reads: TaskRouteReads,
  task: { id?: string; engine?: string | null; provider?: string | null; requestedById: string | null; responsibleId: string | null },
  workspaceId: string,
  runnerId: string | null,
  machine?: SeedMachine,
) {
  const { credential, ...baseline } = await routeBaseline(reads, task, workspaceId, machine);
  const runner = runnerId ? await reads.runner(runnerId, runRequester(task)) : null;
  const owner = await reads.owner(task.responsibleId);
  return {
    ...baseline,
    runtime: baseline.engine,
    hasOwnModelSpace: ownModelSpace(credential, baseline.engine),
    runner,
    modelCatalog: (runner?.modelCatalog ?? null) as RunnerModelCatalog | null,
    runtimeDefaultModels: sanitizeRuntimeDefaultModels(runner?.runtimeDefaultModels),
    planUsage: (runner?.planUsage ?? null) as PlanUsage | null,
    owner,
    permissionMode: PermissionMode.AUTO,
  };
}

export type RouteAgent = NonNullable<Awaited<ReturnType<TaskRouteReads['workspace']>>>;
export type RouteRunner = NonNullable<Awaited<ReturnType<TaskRouteReads['runner']>>>;

/** What reasons call a reported window: by its length, else by the slot it was reported in. */
function windowName(window: PlanUsageWindow | undefined, slot: string): string {
  const mins = window?.windowDurationMins;
  if (!mins) return slot;
  if (mins === 7 * 24 * 60) return 'weekly';
  if (mins % (24 * 60) === 0) return `${mins / (24 * 60)}-day`;
  return mins % 60 === 0 ? `${mins / 60}-hour` : slot;
}

/**
 * When an account's quota goes to waste and whether it is nearly spent, as account selection weighs them
 * (quotaExpiresAt, quotaNearLimit in planUsage.ts): what the SubAgent router spends first (§4.2).
 */
export function quotaTiming(
  snapshot: PlanUsageSnapshot | null | undefined,
  now: Date,
): {
  expiresAt: number | null; expiryWindowMins: number | null; nearLimit: boolean;
  opusUtilization: number | null; fableUtilization: number | null;
} {
  // A model family's own window (Opus or Sonnet weekly, Fable's weekly limit, and Antigravity's
  // per-model-group buckets) caps that family, not the account: it moves the family's rows, never
  // the account's place. modelLimits is display-only for the account's place too: it never fed
  // quotaExpiry or quotaNearLimit.
  const account = snapshot
    ? { ...snapshot, sevenDayOpus: undefined, sevenDaySonnet: undefined, buckets: undefined }
    : snapshot;
  const { at, mins } = quotaExpiry(account, now);
  const opus = snapshot?.sevenDayOpus;
  const live = opus && !(Date.parse(opus.resetsAt ?? '') <= now.getTime());
  // The endpoint names Fable's limit by display name only (`scope.model.id` is null): "Fable".
  const fable = snapshot?.modelLimits?.find((limit) => /^fable\b/i.test(limit.model.trim()));
  const fableLive = fable && !(Date.parse(fable.resetsAt ?? '') <= now.getTime());
  return {
    expiresAt: Number.isFinite(at) ? at : null,
    expiryWindowMins: Number.isFinite(at) ? mins : null,
    nearLimit: quotaNearLimit(account, now),
    opusUtilization: live ? opus.utilization : null,
    fableUtilization: fableLive ? fable.utilization : null,
  };
}

/**
 * The fullest live window of one account's snapshot, the one that caps the whole engine — a model family's
 * own window (Opus weekly) is not one. Null when none is live: one past its reset has given its quota back.
 */
export function fullestWindow(snapshot: PlanUsageSnapshot | null | undefined, now: Date): ModelRoutingEngineState['quota'] {
  const windows: Array<[PlanUsageWindow | undefined, string]> = snapshot
    ? [
      [snapshot.fiveHour, '5-hour'],
      [snapshot.sevenDay, 'weekly'],
      // Kimi Code's monthly pair.
      [snapshot.month, 'monthly'],
      [snapshot.monthCode, 'monthly'],
      [snapshot.primary, windowName(snapshot.primary, 'primary')],
      [snapshot.secondary, windowName(snapshot.secondary, 'secondary')],
      // A Cursor account's usage limit (accountCapWindows). Antigravity's buckets are per model group and judged per row.
      ...accountCapWindows(snapshot),
    ]
    : [];
  let quota: ModelRoutingEngineState['quota'] = null;
  for (const [window, name] of windows) {
    if (!window || Date.parse(window.resetsAt ?? '') <= now.getTime()) continue;
    if (!quota || window.utilization > quota.utilization) quota = { utilization: window.utilization, window: name };
  }
  return quota;
}

/**
 * The account of `engine` a route judges a run on this runner by, and so the one the run has to be launched on: the
 * agent's pick, else Automatic's, as runAccount resolves it (null: a credential or directory of the agent's own).
 * With it, the choices and the runner (with what health says of its accounts) it was decided from.
 */
export function routedAccount(
  engine: AccountEngine,
  agent: RouteAgent,
  runner: RouteRunner,
  now: Date,
  health?: ReadonlyMap<string, RoutingHealthEntry[]>,
  /** This account choice in place of Automatic's pick (engineState's `choice`). */
  choice?: { account: string | null },
) {
  // Automatic's account skips one account health set aside, as it skips a paused one (§7.6), so a second account on
  // the engine is the one judged here; with every account out the pick is today's, and health removes the engine.
  const healthy = runnerWithHealth(runner, 'id' in runner ? (runner.id as string | null) : null, health, now);
  const automatic = choice ? choice.account : automaticAccount(engine, agent, healthy, now);
  const accounts = {
    codexAccount: agent.codexAccount,
    claudeAccount: agent.claudeAccount,
    kimiAccount: agent.kimiAccount,
    antigravityAccount: agent.antigravityAccount,
    cursorAccount: agent.cursorAccount,
    ...(automatic ? { [ACCOUNT_CHOICE[engine]]: automatic } : {}),
  };
  return { healthy, accounts, account: runAccount(engine, agent.env, accounts, healthy, now) };
}

/**
 * Where an engine stands on the target runner for the account a run there would use (§6) — the
 * account `sessions.create` would start it on (automaticAccount, runAccount), signed in as its
 * preflight resolves it (engineAuth, engineLogin). The quota is the fullest window that caps the whole
 * engine; a model family's own window (Opus weekly) only moves the tier's model (§5).
 *
 * Claude's sign-in talks to Anthropic, so on a runner whose Claude connection to Anthropic is in a region
 * Anthropic does not offer Claude in (docs/claude-region-check-contract.md §12) it is ruled out the way a
 * signed-out one is: `sessions.create` would refuse the run there with CLAUDE_REGION_UNSUPPORTED.
 */
export function engineState(
  engine: AccountEngine,
  agent: RouteAgent,
  runner: RouteRunner,
  now: Date,
  health?: ReadonlyMap<string, RoutingHealthEntry[]>,
  /** Judge this account choice instead of Automatic's pick: one account of the runner's, or a SubAgent parent's own
   *  pinned account (claudeAccountStates). Absent: the account a run there would use, as above. */
  choice?: { account: string | null },
): ModelRoutingEngineState {
  const { healthy, accounts, account } = routedAccount(engine, agent, runner, now, health, choice);
  // The routed account's own sign-in, as the runner last reported it (engineAuth): never Default's in its place.
  const login = isLoginEngine(engine) ? engineLogin({ runtime: engine, workspaceEnv: agent.env, accounts, runner, now }) : null;
  const auth = login?.auth ?? null;
  const signedOut = auth === 'no';
  const authUnknown = auth === 'unknown';
  // What the route says of it in words, for the workspace's own route: not for one account judged as if chosen.
  const words = login && !choice ? signInWords(login, !workspaceLeavesAccountToOrbit(engine, agent, runner)) : {};
  // Antigravity's reading travels with its engine health, not in planUsage: folded in as every quota reader does.
  const usage = withEnginePlanUsage(runner.planUsage as PlanUsage | null, sanitizeRunnerEngines(runner.engines));
  const snapshot = account === null ? undefined : spentPlanUsage(usage, engine, account);
  const quota = fullestWindow(snapshot, now);
  // No reading at all, or one without a window fullestWindow reads (a runner that fetched nothing for it).
  // Antigravity reads as read once it reports any bucket (one of a model's own is a reading too); Cursor once it
  // reports its included usage.
  const quotaUnread = !snapshot
    || (![snapshot.fiveHour, snapshot.sevenDay, snapshot.month, snapshot.monthCode, snapshot.primary, snapshot.secondary].some(Boolean)
      && !(snapshot.buckets?.length) && !cursorUsageRead(snapshot));
  const regionBlocked = engine === AgentProvider.CLAUDE && blockedRunnerRegion(runner, now) !== null;
  // Only the SubAgent router reads it (routeSubagent); chooseEngine does not.
  const paused = runnerAccountPausedUntil(runner.accountPauses, engine, account, now) !== null;
  // What account health learned of that account on this runner (§6.1, §7.1): the subject the ingest records it under.
  const subjectAccount = runnerSubjectAccount(account);
  const subject = subjectAccount !== null && 'id' in runner && runner.id
    ? subjectKey({ type: 'runner', runnerId: runner.id, engine, account: subjectAccount })
    : null;
  const entries = health && subject ? health.get(subject) : undefined;
  // The weekly and monthly quotas of that very account, each with its own share, reset and length (docs/model-routing-design.md §6.1): what a
  // task run's pace is read from, per model. Only with the account named, so the reading is the one a run spends.
  const paceBuckets = subject ? longBuckets(engine, snapshot) : [];
  // Antigravity's per-model-group buckets (gemini, 3p, model-own) are judged per model in model-routing.ts.
  const buckets = engine === AgentProvider.ANTIGRAVITY && snapshot?.buckets?.length ? snapshot.buckets : undefined;
  return {
    signedOut, ...(authUnknown ? { authUnknown: true } : {}), quota, ...quotaTiming(snapshot, now), ...(quotaUnread ? { quotaUnread } : {}), ...(regionBlocked ? { regionBlocked } : {}), ...(paused ? { paused } : {}),
    ...(buckets ? { buckets } : {}),
    ...(entries?.length ? { health: entries } : {}),
    ...(paceBuckets.length ? { paceBuckets, paceSubject: subject! } : {}),
    ...words,
  };
}

/** How the route names one of the runner's accounts: its Orbit label, quoted, never its email. */
function routeAccountLabel(account: RunnerEngineAccount): string {
  if (account.name) return `"${account.name}"`;
  if (account.id === DEFAULT_ACCOUNT) return '"Default"';
  return account.formerDefault ? '"Former default"' : account.id;
}

/**
 * Why a sign-in reads as it does when the runner's accounts of the engine disagree (engineState's signInNote and
 * pinnedSignedOut): a run on a signed-in account while Default is signed out says which account will be used; a
 * workspace pinned to a signed-out account while another is signed in names that one. Nothing when they agree.
 */
function signInWords(login: EngineLogin, pinned: boolean): Pick<ModelRoutingEngineState, 'signInNote' | 'pinnedSignedOut'> {
  const accounts = login.health.accounts ?? [];
  // The slot as Orbit names it (usedRunnerEngines lays the owner's names over the runner's), else Default.
  const judged = login.slot
    ? accounts.find((entry) => entry.id === login.slot!.id) ?? login.slot
    : accounts.find((entry) => entry.id === DEFAULT_ACCOUNT);
  if (!judged) return {};
  const defaultOut = accounts.some((entry) => entry.id === DEFAULT_ACCOUNT && entry.auth === 'no');
  if (login.auth === 'yes' && judged.id !== DEFAULT_ACCOUNT && defaultOut) {
    return { signInNote: `The default account is signed out; ${routeAccountLabel(judged)} is signed in and will be used.` };
  }
  const alternative = accounts.find((entry) => entry.id !== judged.id && entry.auth === 'yes');
  if (login.auth === 'no' && pinned && alternative) {
    return { pinnedSignedOut: { account: routeAccountLabel(judged), alternative: routeAccountLabel(alternative) } };
  }
  return {};
}

/**
 * What the runner last reported of the sign-in a run of `engine` there would use, on the account `accounts` resolves
 * to (routedAccount: the agent's pick, else Automatic's): `yes`, `no` or `unknown`, from engineLogin, the resolution
 * sessions.create's preflight reads too. Null when there is nothing to judge: an engine with no login of its own, a
 * credential the workspace's env brings, or a report that cannot place the account (engineLogin).
 *
 * Unlike the preflight, an offline runner is judged by its last report and Cursor CLI by its accounts' sign-in: the
 * preflight lets a session through there (it queues for the machine, or Cursor's login is not judged at create), but
 * routing should not send work to an engine whose every account was last seen signed out.
 */
export function engineAuth(
  engine: string,
  workspaceEnv: unknown,
  accounts: WorkspaceAccountChoices | null | undefined,
  runner: RouteRunner,
  now: Date,
): 'yes' | 'no' | 'unknown' | null {
  if (!isLoginEngine(engine)) return null;
  return engineLogin({ runtime: engine, workspaceEnv, accounts, runner, now })?.auth ?? null;
}

/** One Claude account of a runner as a SubAgent's route judges it (claudeAccountStates). */
export interface RouteAccountState {
  /** The runner's slot id (`default` for its own sign-in): what the child's exec is built on. */
  id: string;
  /** What the Why line calls it: the name it has in Orbit, quoted, else its id. */
  label: string;
  /** The account the parent's route judged before there were several (engineState's: Automatic's pick). */
  primary: boolean;
  state: ModelRoutingEngineState;
}

/**
 * The Claude accounts a SubAgent's route judges, for the parent session's account and whether it was picked by hand
 * (docs/subagent-design.md §4.2). Pinned — the workspace does not leave the account to Orbit, or the session's pick is
 * ACCOUNT_PINNED — it is the one account the child runs on, the session's choice else the workspace's, and the answer
 * is that account's engineState alone (`pinned`). Otherwise every account the runner reports, each judged by
 * engineState as if it were the one chosen, the one engineState judges today (Automatic's pick) marked `primary`;
 * null when the runner reports fewer than two, and the route reads the engine as it always has. Task runs never ask.
 */
export function claudeAccountStates(
  agent: RouteAgent,
  runner: RouteRunner,
  now: Date,
  health: ReadonlyMap<string, RoutingHealthEntry[]> | undefined,
  parent: { account: string | null; pinned: boolean },
): { pinned: ModelRoutingEngineState } | { accounts: RouteAccountState[] } | null {
  const engine = AgentProvider.CLAUDE;
  if (parent.pinned || !workspaceLeavesAccountToOrbit(engine, agent, runner)) {
    return { pinned: engineState(engine, agent, runner, now, health, { account: parent.account ?? agent.claudeAccount }) };
  }
  const listed = usedRunnerEngines({ engines: runner.engines, accountNames: runner.accountNames, defaultRemoved: runner.defaultRemoved })
    ?.find((entry) => entry.engine === engine)?.accounts ?? [];
  if (listed.length < 2) return null;
  const healthy = runnerWithHealth(runner, 'id' in runner ? (runner.id as string | null) : null, health, now);
  const primary = automaticAccount(engine, agent, healthy, now)
    ?? runAccount(engine, agent.env, { claudeAccount: agent.claudeAccount }, healthy, now);
  return {
    accounts: listed.map((account) => ({
      id: account.id,
      label: account.name ? `"${account.name}"` : account.id,
      primary: account.id === primary,
      state: engineState(engine, agent, runner, now, health, { account: account.id }),
    })),
  };
}

/** The engine a task's newest work run was created on: what a verification looks past (§6). */
async function lastRunEngine(reads: TaskRouteReads, taskId: string): Promise<string | null> {
  const run = await reads.prisma.session.findFirst({
    where: { ownerId: reads.ownerId, taskId, startsTaskWork: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { engine: true, provider: true, providerBuiltin: true, ownerId: true },
  });
  return run ? sessionEngine(reads.prisma, run) : null;
}

/** For a verification task, the engine the task it verifies last ran on (§6): the pick moves off it when it can. */
async function routeEngines(
  reads: TaskRouteReads,
  task: TaskRouteSubject,
): Promise<NonNullable<ModelRoutingInput['engines']>> {
  return { verifiedRunEngine: task.verifiesTaskId ? await lastRunEngine(reads, task.verifiesTaskId) : null };
}

/** The arm and row a decision's draw recorded, as the history and the run summaries carry them: neither key for a run
 *  no draw recorded. */
function drawOf(row: { trialArm: string | null; trialRowId: string | null }): {
  trialArm?: ModelRoutingTrialArm; trialRowId?: string;
} {
  return {
    ...(row.trialArm ? { trialArm: row.trialArm as ModelRoutingTrialArm } : {}),
    ...(row.trialRowId ? { trialRowId: row.trialRowId } : {}),
  };
}

/**
 * The task's work runs as the router reads them (§3.3): newest first, numbered in the order they
 * were started ("run 1" is the first), each with the tier its own Route Decision named — a shadow
 * one included — the tier its pick ran at, and how it ended.
 *
 * A verifier's FAIL and the owner's SEND_BACK come after the run they judge, so each belongs to the
 * newest run started before it: the reading the routing report counts failures by (§10.1), so the
 * run routing escalated after is the run the report counts as failed. A verifier keeps only the
 * verdict it holds now, dated by its row's last write.
 */
export async function readRunHistory(
  prisma: PrismaService,
  ownerId: string,
  taskId: string,
): Promise<ModelRoutingRun[]> {
  const runs = await prisma.session.findMany({
    where: { ownerId, taskId, startsTaskWork: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, createdAt: true, ...RELEASE_FAILURE_SELECT, ...LEGACY_STATUS_SELECT, error: true, failureKind: true, failureCode: true, accountHealthEffect: true, checkUnavailable: true,
      engine: true, provider: true, providerBuiltin: true, ownerId: true, model: true, effort: true,
    },
  });
  // The engine each ran on: its recorded one, else what the old rules derive (§5.4).
  const engines = await sessionEnginesOf(prisma, runs);
  if (runs.length === 0) return [];
  const decisions = await prisma.taskRouteDecision.findMany({
    where: { ownerId, taskId, sessionId: { in: runs.map((run) => run.id) } },
    select: { sessionId: true, level: true, pickLevel: true, trialArm: true, trialRowId: true },
  });
  const failedVerdicts = await prisma.task.findMany({
    where: { ownerId, verifiesTaskId: taskId, verdict: TaskVerdict.FAIL },
    select: { updatedAt: true },
  });
  const sendBacks = await prisma.taskEvidenceDecision.findMany({
    where: { ownerId, taskId, decision: TaskEvidenceDecisionValue.SEND_BACK },
    select: { decidedAt: true },
  });
  const levels = new Map(decisions.map((row) => [row.sessionId, row.level]));
  // The tier each ran at (the pick's own row); null on a decision recorded before the column, and for an untiered pick.
  const ranLevels = new Map(decisions.map((row) => [row.sessionId, row.pickLevel]));
  const draws = new Map(decisions.map((row) => [row.sessionId, drawOf(row)]));
  return runs.map((run, index): ModelRoutingRun => {
    // The run failed: released by a failure (common/session-release.ts).
    const failed = releaseWasFailure(run);
    const notCounted = failed || run.checkUnavailable ? runNotCounted(run) : null;
    const next = runs[index + 1]?.createdAt;
    const judged = (at: Date) => at >= run.createdAt && (!next || at < next);
    return {
      ordinal: index + 1,
      // The word derived from the facts (plan §3.1); a task's run is never a LANDING container.
      status: legacySessionStatus(run),
      // Skipped for escalation when its failure was the account's, the provider's or Orbit's own (common/run-not-counted.ts,
      // §7.4). An unavailable check is parked, so it need not be a failed release.
      ...(notCounted ? { notCounted } : {}),
      ...(failed && run.accountHealthEffect === 'TRIAL' ? { trialOf: run.provider } : {}),
      level: MODEL_ROUTING_LEVELS.find((level) => level === levels.get(run.id)) ?? null,
      ranLevel: MODEL_ROUTING_LEVELS.find((level) => level === ranLevels.get(run.id)) ?? null,
      ...draws.get(run.id),
      model: run.model,
      effort: run.effort,
      runtime: engines.get(run.id) ?? undefined,
      // The run's own end first, then what was said about its work afterwards.
      outcome: failed
        ? (readExecutableAcceptanceOutcome(run.error) ? 'ACCEPTANCE_FAILED' : 'FAILED')
        : failedVerdicts.some((row) => judged(row.updatedAt)) ? 'VERIFICATION_FAILED'
          : sendBacks.some((row) => judged(row.decidedAt)) ? 'SENT_BACK'
            : 'OK',
    };
  }).reverse();
}

/** Who the session of a task's run is requested by, as it is created: the one the task answers to. */
export const runRequester = (task: { requestedById: string | null; responsibleId: string | null }): string | null => personOf(task) ?? null;

/** What a dispatch already holds of the task it routes. */
export interface TaskRouteSubject {
  id: string;
  requestedById: string | null;
  responsibleId: string | null;
  engine?: string | null;
  provider?: string | null;
  model?: string | null;
  modelHint?: string | null;
  modelHintReason?: string | null;
  completionCriterion?: string | null;
  acceptanceCommand?: string | null;
  verifiesTaskId?: string | null;
  isForeman?: boolean | null;
}

/**
 * Route one fresh run: read the router's inputs, call it, and return the decision with the
 * baseline and features it is recorded with (§7.3).
 *
 * `applied` whenever a tier was decided: the run is then created on the routed provider, model and
 * effort (§7.4). There is no per-Agent switch any more (owner, 2026-11-20; `workspace.modelRouting`
 * is no longer read): the account's switch alone decides.
 *
 * Null when the account has smart model selection off (common/model-routing-switch.ts): routing
 * does not exist then, so there is no decision to record, and the run is dispatched as before routing.
 */
/** What a dispatch acts on before it freezes a plan (docs/routing-account-health-design.md §6.5, §7.5). */
interface PlannedHealth {
  /** Nothing can run it now: no run is started, and the task waits. */
  hold?: ModelRoutingHold;
  /** The pick's account is due its trial, which the dispatch claims before the run starts. */
  trial?: { subject: string; scopeModel: string; provider: string };
}

/**
 * A planned route, with what the dispatch acts on before it freezes one. With smart model selection off there is no
 * route, and only what account health says of the baseline's account (`notRouted`): the run is dispatched as before
 * routing, unless health holds it.
 */
export type PlannedTaskRunRoute = (TaskRunRoute & PlannedHealth & { notRouted?: undefined }) | (PlannedHealth & { notRouted: true });

/** The route a plan freezes, without what the dispatch acted on: null when nothing was routed. */
export function routeOfPlan(planned: PlannedTaskRunRoute | null): TaskRunRoute | null {
  if (!planned || planned.notRouted) return null;
  const { hold: _hold, trial: _trial, notRouted: _notRouted, ...route } = planned;
  return route;
}

/**
 * A task run's route, and the hold a run on Orbit's own models meets when they answer nothing now (orbit-models-hold.ts),
 * whichever way that run came to them: routed, pinned or by default. A run that nothing of the account's own can take for want of
 * quota starts on them instead of waiting, where an owner allows it (continuedRun).
 */
export async function planTaskRunRoute(...args: Parameters<typeof planRoute>): Promise<PlannedTaskRunRoute | null> {
  const planned = await planRoute(...args);
  const [reads, task, { id, runnerId, machine }] = args;
  if (!orbitModelsEnabled()) return planned;
  const continued = await continuedRun(planned, ...args);
  if (continued || planned?.hold) return continued ?? planned;
  const provider = planned && !planned.notRouted
    ? (planned.applied && planned.provider) || planned.baseline.provider
    : (await routeEnvironment(reads, task, id, runnerId, machine)).provider;
  if (provider !== ORBIT_MODELS_PROVIDER_SLUG) return planned;
  const hold = await orbitModelsTaskHold(reads.prisma as unknown as Prisma.TransactionClient, reads.ownerId, task.id, reads.now);
  if (!hold) return planned;
  return planned ? { ...planned, hold } : { notRouted: true, hold };
}

/**
 * The run on Orbit's own models that a task's run becomes when a quota or a model's capacity keeps the account it would spend
 * from taking it (docs/orbit-models-design.md §7), or null: not where no owner has turned "continue on Orbit models" on, not for a
 * task that pins its engine, provider or model, not while another account of the owner's takes the run, and not while Orbit models
 * would answer nothing, when the task waits for its own account as before.
 */
async function continuedRun(
  planned: PlannedTaskRunRoute | null, ...[reads, task, workspace, , health]: Parameters<typeof planRoute>
): Promise<PlannedTaskRunRoute | null> {
  if (task.engine || task.provider || task.model) return null;
  const routed = planned && !planned.notRouted ? planned : null;
  // Kept on an account of the owner's that can take it, or waiting for a model of its tier.
  if (planned?.hold ? planned.hold.kind !== 'ACCOUNT_NEEDS_ACTION' : routed?.applied) return null;
  const db = reads.prisma as unknown as Prisma.TransactionClient;
  if (!await continuesOnOrbitModels(db, reads.ownerId)) return null;
  const env = await routeEnvironment(reads, task, workspace.id, workspace.runnerId, workspace.machine);
  if (env.provider === ORBIT_MODELS_PROVIDER_SLUG) return null;
  const baseline = routed?.baseline ?? recordedBaseline(env, env.seedModel ?? null, null);
  const model = env.seedModel ?? (baseline.runtimeDefaultModel as string | null);
  const pool = await subagentRouteInput(db, {
    ownerId: reads.ownerId,
    requestedById: runRequester(task),
    responsibleId: task.responsibleId,
    workspaceId: workspace.id,
    runnerId: workspace.runnerId,
    workspaceEnv: workspace.machine?.env,
    dto: { toolUseId: '', type: 'task', definitionSource: 'builtin' },
    parent: { engine: env.engine, provider: env.provider, model: model ?? '', effort: null },
    now: reads.now,
    health: health ?? await reads.health(),
    onOrbitModels: true,
  });
  const ranOut = planned?.hold
    ? quotaRanOut({ ...pool, providers: pool.providers.filter((entry) => entry.slug === env.provider) })
    : quotaRanOut(pool, { provider: env.provider, model });
  if (!ranOut || subagentCandidateRefusal(pool, ORBIT_MODELS_PROVIDER_SLUG, AgentProvider.OPENCODE)) return null;
  if (await orbitModelsTaskHold(db, reads.ownerId, task.id, reads.now)) return null;
  return {
    policyVersion: MODEL_ROUTING_POLICY_VERSION, applied: true, level: null, pickLevel: null,
    engine: AgentProvider.OPENCODE, provider: ORBIT_MODELS_PROVIDER_SLUG, model: ORBIT_MODELS[0].value, effort: null,
    baseline, features: routed?.features ?? {}, reasons: [...(routed?.reasons ?? []), `[quota] ${CONTINUED_ON_ORBIT_MODELS}`],
  };
}

/** What a run would start on without a route, as its Route Decision records it. */
function recordedBaseline(env: Awaited<ReturnType<typeof routeEnvironment>>, model: string | null, effort: string | null): Record<string, unknown> {
  return {
    engine: env.engine,
    engineSource: env.engineSource,
    provider: env.provider,
    providerSource: env.providerSource,
    // Null is the runtime default, which the first claim resolves.
    model,
    runtimeDefaultModel: env.hasOwnModelSpace
      ? null
      : env.runtimeDefaultModels[env.runtime as AgentProvider]
        ?? firstRuntimeCatalogModel(env.modelCatalog, env.runtime as AgentProvider)
        ?? null,
    effort,
    permissionMode: env.permissionMode,
  };
}

async function planRoute(
  reads: TaskRouteReads,
  task: TaskRouteSubject,
  workspace: { id: string; runnerId: string; machine?: SeedMachine },
  prompt: string,
  health?: ReadonlyMap<string, RoutingHealthEntry[]>,
  preview = false,
): Promise<PlannedTaskRunRoute | null> {
  if (!modelRoutingEnabled(await reads.owner(task.responsibleId))) return baselineHealthPlan(reads, task, workspace, health);
  const { prisma, ownerId } = reads;
  const env = await routeEnvironment(reads, task, workspace.id, workspace.runnerId, workspace.machine);
  const agent = await reads.workspace(workspace.id);
  const history = await readRunHistory(prisma, ownerId, task.id);
  const dependents = await prisma.taskDependency.count({ where: { dependsOnTaskId: task.id } });
  // The effort `sessions.create` gives a run that names none: the Agent's, else the account's.
  const named = agent && agent.effort !== null
    ? agent.effort
    : ((env.owner?.preferences ?? {}) as { defaultEffort?: string }).defaultEffort || undefined;
  const effort = normalizeEffortForProvider(env.engine as AgentProvider, named) || null;
  const modelHint = MODEL_ROUTING_LEVELS.find((level) => level === task.modelHint) ?? null;
  const engines = await routeEngines(reads, task);
  const baselineModel = task.model ?? env.seedModel ?? null;
  // The pool the SubAgent router picks from, read for this Agent's runner the way a SubAgent there reads it.
  const pool = await subagentRouteInput(prisma as unknown as Prisma.TransactionClient, {
    ownerId,
    requestedById: runRequester(task),
    responsibleId: task.responsibleId,
    workspaceId: workspace.id,
    runnerId: workspace.runnerId,
    workspaceEnv: workspace.machine?.env,
    dto: { toolUseId: '', type: 'task', definitionSource: 'builtin' },
    parent: { engine: env.engine, provider: env.provider, model: baselineModel ?? '', effort },
    now: reads.now,
    health: health ?? await reads.health(),
  });
  const structuralFeatures = {
    completionCriterion: task.completionCriterion ?? null,
    hasAcceptanceCommand: task.acceptanceCommand != null,
    verifiesTask: task.verifiesTaskId != null,
    isForeman: task.isForeman === true,
    dependents,
    promptChars: prompt.length,
  };
  // The account's, for every Agent (owner, 2026-11-19).
  const optimizeFor = optimizeForOf(await reads.owner(task.responsibleId));
  const adaptive = await reads.adaptive();
  // The cap's count as this run finds it: what is recorded, and what the other tasks of this batch were just given.
  const explored = adaptive.exploration ? await reads.exploreRuns() : null;
  const exploreRuns = new Map(explored?.recorded);
  for (const [taskId, cell] of explored?.picked ?? []) {
    if (taskId !== task.id) exploreRuns.set(cell, (exploreRuns.get(cell) ?? 0) + 1);
  }
  // The same for each row on trial, against both of its caps.
  const tried = adaptive.tierTrials ? await reads.trialPicks() : null;
  const trialRuns = tried ? new Map<string, TierTrialRuns>() : undefined;
  for (const row of trialRuns ? pool.modelTiers : []) {
    if (!row.trial) continue;
    const recorded = await reads.trialRuns(row.id, row.trial.tier, row.trial.startedAt);
    const batch = [...tried!].filter(([taskId, rowId]) => taskId !== task.id && rowId === row.id).length;
    trialRuns!.set(row.id, { day: recorded.day + batch, episode: recorded.episode + batch });
  }
  // The hourly cap's count (docs/model-routing-design.md §6.1): eligible first runs and, by account, the ones sent to
  // a subscription behind pace, with this batch's own.
  const paced = await reads.paceRuns();
  let eligible = paced.eligible;
  const bySubject = new Map(paced.recorded);
  for (const [taskId, subject] of paced.picked) {
    if (taskId === task.id) continue;
    eligible += 1;
    if (subject) bySubject.set(subject, (bySubject.get(subject) ?? 0) + 1);
  }
  const paceRuns = { eligible, bySubject };
  const input: ModelRoutingInput = {
    optimizeFor,
    adaptive: adaptive.enabled,
    draw: { taskId: task.id, exploration: adaptive.exploration, exploreRuns, paceRuns, ...(trialRuns ? { trialRuns } : {}) },
    relaxBlockedPins: relaxBlockedPinsOf(await reads.owner(task.responsibleId)),
    features: structuralFeatures,
    task: {
      engine: task.engine ?? null,
      provider: task.provider ?? null,
      model: task.model ?? null,
      modelHint,
      modelHintReason: task.modelHintReason ?? null,
    },
    baseline: { engine: env.engine, engines: env.engines, provider: env.provider, model: baselineModel, effort },
    history,
    environment: {
      runtime: env.runtime,
      hasOwnModelSpace: env.hasOwnModelSpace,
      modelCatalog: env.modelCatalog,
      runtimeDefaultModels: env.runtimeDefaultModels,
      defaultPermissionMode: env.permissionMode,
      planUsage: env.planUsage,
    },
    engines,
    pool,
  };
  const decision = routeTaskRun(input);
  // Routed again in the same batch (a lost trial claim, a re-plan), a task counts once, as what it was given last.
  // Looking at an attachment spends none of a batch's trial, exploration or pace allowance.
  if (!preview) {
    if (decision.explore && decision.level) explored?.picked.set(task.id, exploreCellKey(decision.explore.rowId, decision.level));
    else explored?.picked.delete(task.id);
    if (decision.tierTrial?.arm === 'trial') tried?.set(task.id, decision.tierTrial.rowId);
    else tried?.delete(task.id);
    if (decision.quotaPaceEligible) paced.picked.set(task.id, decision.quotaPace?.subject ?? null);
    else paced.picked.delete(task.id);
  }
  const tierSource = routedTierSource(input, decision.level);
  // The run the router compared against: the newest one that is counted (§7.4).
  const skipped = history.findIndex((run) => !run.notCounted);
  const last = skipped < 0 ? undefined : history[skipped];
  const passedOver = skipped < 0 ? history : history.slice(0, skipped);
  const lastLevel = last ? priorLevel(last, env.runtime, pool.modelTiers) : null;
  const escalatedFrom = decision.level && lastLevel && last?.outcome !== 'OK'
    && MODEL_ROUTING_LEVELS.indexOf(decision.level) > MODEL_ROUTING_LEVELS.indexOf(lastLevel)
    ? lastLevel
    : null;
  return {
    policyVersion: decision.policyVersion,
    // Only a decided tier is applied: one that kept the baseline (a model pin, no suggestion, no
    // provider that can take it) changes nothing. A pin relaxed off an account health set aside is applied too
    // (docs/routing-account-health-design.md §7.5): a model pin moves with no tier.
    applied: decision.level !== null || decision.relaxed === true,
    level: decision.level,
    engine: decision.engine,
    provider: decision.provider,
    model: decision.model,
    effort: decision.effort,
    pickLevel: decision.pickLevel ?? null,
    // The arm and row of a draw (docs/model-tier-adaptive-design.md §6.6, §6.12): a tier trial run or its control, or
    // an exploration run. Every other run records none.
    ...(decision.explore ? { trialArm: 'explore' as const, trialRowId: decision.explore.rowId } : {}),
    ...(decision.tierTrial ? { trialArm: decision.tierTrial.arm, trialRowId: decision.tierTrial.rowId } : {}),
    baseline: recordedBaseline(env, baselineModel, effort),
    // No ids: earlier runs are named by ordinal, as the clients name them.
    features: {
      modelHint,
      // Where the tier came from (docs/model-tier-adaptive-design.md §6.6): absent when no tier was routed.
      ...(tierSource ? { tierSource } : {}),
      // The tier tried, the arm and the draw's value (§6.6): no id.
      ...(decision.tierTrial
        ? { tierTrial: { tier: decision.level, arm: decision.tierTrial.arm, draw: decision.tierTrial.draw } }
        : {}),
      // The tier explored, the draw's value and the part of the queue that gave the run (§6.12): no id.
      ...(decision.explore ? { tierExplore: { tier: decision.level, draw: decision.explore.draw, part: decision.explore.part } } : {}),
      // A run sent to a subscription behind pace (docs/model-routing-design.md §6.1): the account, the quota and its
      // reading, and both deficits. It stays a normal first run of its tier for the adaptive tiers (owner, 2026-12-04);
      // this is what tells it apart, and what the hourly cap counts.
      ...(decision.quotaPace ? { quotaPace: decision.quotaPace } : {}),
      // A first run that could have been sent so, sent or kept: the cap's share is of these (§6.1).
      ...(decision.quotaPaceEligible ? { quotaPaceEligible: true } : {}),
      ...structuralFeatures,
      optimizeFor,
      priorRuns: history.length,
      priorFailures: history
        .filter((run) => run.outcome !== 'OK' && !run.notCounted).length,
      quotaFailuresSkipped: passedOver.filter((run) => run.notCounted === 'usage-limit').length,
      capacityFailuresSkipped: passedOver.filter((run) => run.notCounted === 'capacity').length,
      // The rest of what §7.4 does not count: an account's refusal, a lost connection, a failure at admission.
      accountFailuresSkipped: passedOver.filter((run) => run.notCounted === 'account' || run.notCounted === 'admission').length,
      // `level` is the tier the run counts as (priorLevel): the one it ran at, when its decision recorded one.
      lastRun: last
        ? { ordinal: last.ordinal, level: lastLevel, model: last.model ?? null, outcome: last.outcome }
        : null,
      escalatedFrom,
      opusWeeklyUtilization: env.planUsage?.claude?.sevenDayOpus?.utilization ?? null,
      verifiedRunEngine: engines.verifiedRunEngine ?? null,
    },
    reasons: decision.reasons,
    ...(decision.hold ? { hold: decision.hold } : {}),
    ...(decision.trial ? { trial: decision.trial } : {}),
  };
}

/** UserPreferences.relaxBlockedPins (docs/routing-account-health-design.md §7.5): on only when written true. */
export function relaxBlockedPinsOf(owner: { preferences: unknown } | null | undefined): boolean {
  return (owner?.preferences as { relaxBlockedPins?: unknown } | null | undefined)?.relaxBlockedPins === true;
}

/**
 * The plan of a run that is not routed, the owner's smart model selection being off: what account health says of the
 * account its baseline (or its pins) would spend. A run there is not started while health sets that account aside,
 * and claims the trial it is due, as a routed one does (§6.5, §7.5); no tier and no relaxation, which are routing.
 * Null when health has nothing to say: an owner with no live row pays the one read the dispatch makes anyway.
 */
async function baselineHealthPlan(
  reads: TaskRouteReads,
  task: TaskRouteSubject,
  workspace: { id: string; runnerId: string; machine?: SeedMachine },
  health?: ReadonlyMap<string, RoutingHealthEntry[]>,
): Promise<PlannedTaskRunRoute | null> {
  const index = health ?? await reads.health();
  if (![...index.values()].some((entries) => entries.length > 0)) return null;
  const env = await routeEnvironment(reads, task, workspace.id, workspace.runnerId, workspace.machine);
  const baselineModel = task.model ?? env.seedModel ?? null;
  const pool = await subagentRouteInput(reads.prisma as unknown as Prisma.TransactionClient, {
    ownerId: reads.ownerId,
    requestedById: runRequester(task),
    responsibleId: task.responsibleId,
    workspaceId: workspace.id,
    runnerId: workspace.runnerId,
    workspaceEnv: workspace.machine?.env,
    dto: { toolUseId: '', type: 'task', definitionSource: 'builtin' },
    parent: { engine: env.engine, provider: env.provider, model: baselineModel ?? '', effort: null },
    now: reads.now,
    health: index,
  });
  const verdict = baselineHealth({
    task: { engine: task.engine ?? null, provider: task.provider ?? null, model: task.model ?? null },
    baseline: { engine: env.engine, engines: env.engines, provider: env.provider, model: baselineModel, effort: null },
    history: [],
    environment: { runtime: env.runtime },
    pool,
  });
  return verdict.hold || verdict.trial ? { notRouted: true, ...verdict } : null;
}

/**
 * Write a fresh run's Route Decision, once per run request: `UNIQUE (task_id, request_token)` makes
 * a takeover replaying the same plan meet its predecessor's row and add nothing.
 *
 * `sessionId` is the Session the plan names, which does not exist yet — and never will if the
 * dispatch is refused — so the column carries no foreign key.
 */
export async function recordTaskRouteDecision(
  prisma: PrismaService,
  decision: { ownerId: string; taskId: string; requestToken: string; sessionId: string; route: TaskRunRoute },
): Promise<void> {
  const { route } = decision;
  await prisma.taskRouteDecision.createMany({
    data: [{
      ownerId: decision.ownerId,
      taskId: decision.taskId,
      requestToken: decision.requestToken,
      sessionId: decision.sessionId,
      applied: route.applied,
      policyVersion: route.policyVersion,
      level: route.level,
      // The tier the run runs at (§3.3); a plan frozen before routes carried it records none.
      pickLevel: route.pickLevel ?? null,
      // How the draw recorded the run and the row it tried or explored (§6.6, §6.12); NULL on every other run.
      trialArm: route.trialArm ?? null,
      trialRowId: route.trialRowId ?? null,
      // The credential the run spends — an engine's own sign-in is named by the engine (§4.4).
      provider: route.provider ?? route.engine ?? '',
      model: route.model,
      effort: route.effort,
      baseline: route.baseline as Prisma.InputJsonValue,
      features: route.features as Prisma.InputJsonValue,
      reasons: route.reasons,
    }],
    skipDuplicates: true,
  });
}

/** What clients show beside one run (§7.5): the decision, without its baseline and features. */
export interface TaskRouteSummary {
  level: ModelRoutingLevel | null;
  provider: string;
  model: string | null;
  effort: string | null;
  applied: boolean;
  /** One tier above the previous run, because that run failed — the ↑ beside the tier. */
  escalated: boolean;
  reasons: string[];
  /** The §7.5 sentence when the run went elsewhere because its pin could not run (`relaxedRunSentence`); else null. */
  relaxedRun: string | null;
  policyVersion: number;
  decidedAt: Date;
  /** The draw's arm and the model tier table row it tried or explored (docs/model-tier-adaptive-design.md §6.6,
   *  §6.12); absent for a run no draw recorded. */
  trialArm?: ModelRoutingTrialArm;
  trialRowId?: string;
  /** A tier trial run (§6.6), for a client to mark: the model that ran and the tier tried. Not set on a control run. */
  tierTrial?: { model: string; tier: ModelRoutingLevel };
  /** An own-tier exploration run (§6.12), for a client to mark: the model that ran and the tier explored. */
  tierExplore?: { model: string; tier: ModelRoutingLevel };
}

/**
 * The §7.5 sentence of a run that went elsewhere because its pin could not run: which pin, where it ran and why, as
 * model-routing's relaxedPin and samePinnedModel wrote it into the decision's reasons. Null for any other run.
 */
export function relaxedRunSentence(reasons: readonly string[] | null | undefined): string | null {
  return reasons?.find((r) => r.startsWith('Pinned to ') && r.includes("can't run now")) ?? null;
}

/** The Route Decision behind each of these Sessions; a Session without one is absent from the map. */
export async function readTaskRouteSummaries(
  prisma: PrismaService,
  ownerId: string,
  sessionIds: string[],
): Promise<Map<string, TaskRouteSummary>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await prisma.taskRouteDecision.findMany({
    where: { ownerId, sessionId: { in: sessionIds } },
    orderBy: { createdAt: 'asc' },
    select: {
      sessionId: true,
      level: true,
      provider: true,
      model: true,
      effort: true,
      applied: true,
      features: true,
      reasons: true,
      policyVersion: true,
      createdAt: true,
      trialArm: true,
      trialRowId: true,
    },
  });
  return new Map(rows.map((row) => [row.sessionId!, {
    level: row.level as ModelRoutingLevel | null,
    provider: row.provider,
    model: row.model,
    effort: row.effort,
    applied: row.applied,
    escalated: (row.features as { escalatedFrom?: unknown } | null)?.escalatedFrom != null,
    reasons: row.reasons,
    relaxedRun: relaxedRunSentence(row.reasons),
    policyVersion: row.policyVersion,
    decidedAt: row.createdAt,
    ...drawOf(row),
    ...(row.trialArm === 'trial' && row.model && row.level
      ? { tierTrial: { model: row.model, tier: row.level as ModelRoutingLevel } }
      : {}),
    ...(row.trialArm === 'explore' && row.model && row.level
      ? { tierExplore: { model: row.model, tier: row.level as ModelRoutingLevel } }
      : {}),
  }]));
}

/** One entry of the task's Suggested picker: the model and effort a tier resolves to (§7.5). */
export interface ModelHintOption {
  level: ModelRoutingLevel;
  /** The engine the model runs on: a route may leave the task's own. Null exactly when `model` is. */
  engine: string | null;
  provider: string | null;
  /** Null when the engine has no tier table, or no runner of the Agent's has reported its models. */
  model: string | null;
  label: string | null;
  effort: string | null;
}

/**
 * Each tier as the router would resolve it for this task on its Agent's runner, from the same pool
 * and the same catalogue rules — so the picker never shows a model routing would not pick. What
 * the runner says of each sign-in and every account's quota are left out: they move a single
 * decision, not what a tier means.
 */
export async function readModelHintOptions(
  reads: TaskRouteReads,
  task: {
    id?: string; engine?: string | null; provider?: string | null; assigneeId?: string | null; requestedById: string | null; responsibleId: string | null;
  },
  machine?: SeedMachine,
): Promise<ModelHintOption[]> {
  const agent = task.assigneeId ? await reads.workspace(task.assigneeId) : null;
  const runnerId = machine?.runnerId ?? agent?.runnerId ?? null;
  const env = agent ? await routeEnvironment(reads, task, task.assigneeId!, runnerId, machine) : null;
  const read = agent && env ? await subagentRouteInput(reads.prisma as unknown as Prisma.TransactionClient, {
    ownerId: reads.ownerId,
    requestedById: runRequester(task),
    responsibleId: task.responsibleId,
    workspaceId: task.assigneeId!,
    runnerId, workspaceEnv: machine?.env,
    dto: { toolUseId: '', type: 'task', definitionSource: 'builtin' },
    parent: { engine: env.engine, provider: env.provider, model: '', effort: null },
    now: reads.now,
  }) : null;
  const pool = read && {
    ...read,
    engines: null,
    providers: read.providers.map(({ account: _account, ...provider }) => (provider.pool
      ? { ...provider, pool: { members: provider.pool.members.map((m) => ({ label: m.label })) } }
      : provider)),
  };
  return MODEL_ROUTING_LEVELS.map((level) => {
    const decision = env && routeTaskRun({
      task: { engine: task.engine ?? null, provider: task.provider ?? null, modelHint: level },
      baseline: { engine: env.engine, engines: env.engines, provider: env.provider, model: null, effort: null },
      history: [],
      environment: {
        runtime: env.runtime,
        hasOwnModelSpace: env.hasOwnModelSpace,
        modelCatalog: env.modelCatalog,
        runtimeDefaultModels: env.runtimeDefaultModels,
        defaultPermissionMode: env.permissionMode,
      },
      pool,
    });
    const model = decision?.level ? decision.model : null;
    return {
      level,
      engine: model ? decision!.engine : null,
      provider: (model ? decision!.provider : null) ?? env?.provider ?? task.provider ?? null,
      model,
      label: model ? runnerCatalogRow(decision!.engine, model, env!.modelCatalog)?.label ?? model : null,
      effort: model ? decision!.effort : null,
    };
  });
}
