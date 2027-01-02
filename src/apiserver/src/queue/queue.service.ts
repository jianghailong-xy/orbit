import { randomUUID } from 'crypto';
import { runnerHoldSql, runnerTakesSessionSql } from '../runners/added-runner';
import { claudeSwapHoldsSession } from '../runners/claude-account-swap';
import { acceptancePreflightClaimFields } from '../tasks/acceptance-preflight';
import { setTimeout as delay } from 'node:timers/promises';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma, type ManagedRunnerManagementState } from '@prisma/client';
import { helpAskMarkerOf } from '../help/help-ask-marker';
import { sessionsLastRunElsewhere } from './ran-elsewhere';
import {
  AgentProvider,
  isAccountEngine,
  ClaimedSession,
  PermissionMode,
  credentialEngines,
  credentialIsAnthropicBound,
  fastModeAvailable,
  DRIVE_CHAT_CWD_V1,
  HELP_ASK_V1,
  OVER_CAPACITY_V1,
  WORKSPACE_FRESH_BASE_V1,
  openCodeKeyOf,
  type AnthropicBoundCredential,
  type PlanUsageSnapshot,
  type RunnerModelCatalog,
} from '@orbit/shared';
import { PrismaService } from '../prisma/prisma.service';
import { isSystemWorkspace } from '../workspaces/visible-workspace';
import { runModelOn, runtimeCatalogModels } from '../common/runtime-model';
import { sessionHeldSql } from '../common/session-release';
import { turnStateFilter, turnStateOf } from '../sessions/session-turn-state';
import { anthropicGatewayEnabled, engineTableOptions, withKeyGatewayToken } from '../providers/key-gateway';
import { ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from '../providers/orbit-models';
import {
  claudeCodexLoginEnabled,
  codexLoginClaudeExecRow,
  isOwnCodexLoginPool,
  poolTableOptions,
} from '../providers/codex-login-claude';
import { codexPoolUnavailableReason } from '../providers/codex-login';
import { keyCanRun as poolKeyCanRun, poolOfferedModels } from '../providers/codex-pool-models';
import { loginCanRun, loginPoolResumesAt, loginRunsAgainAt, type LoginAccount } from '../providers/pool-login-select';
import { accountName } from '../providers/codex-login-gateway';
import { choosePoolCredential } from '../providers/pool-credential-select';
import {
  accountPoolRuntime,
  adminOnlyProviderRefusal,
  builtinSessionEngine,
  credentialHoldMessage,
  engineBaseEnv,
  engineIncompatibleMessage,
  isBuiltinProvider,
  keyCredential,
  keyHasNoModelFor,
  keyRowEngine,
  openCodeKeyRows,
  resolveProviderExec,
  runsOnOpenCode,
  runtimeOfferedDefault,
  usableProviderScope,
  usableProviderSql,
  type ModelProviderRow,
} from '../providers/custom-provider';
import { legacySessionEngine, recordedEngine } from '../providers/session-engine';
import { dispatchKeyRow, keyRowForSlug } from '../providers/engine-provider';
import { noModelsRefusal } from '../providers/preset-overlay';
import { ProviderPlanUsageService } from '../providers/plan-usage.service';
import { isPoolCandidate, poolUnavailableReason } from '../providers/pool-admission';
import { keyCanRun, keyRunsAgainAt, poolKeysResumeAt } from '../providers/pool-key-select';
import {
  mintPoolGatewayToken,
  mintPoolLoginToken,
  sharedPoolExecRow,
  sharedPoolKeyCandidates,
  sharedPoolUnavailableReason,
} from '../providers/shared-pool';
import { PoolNotices } from '../providers/pool-notice';
import { ACCOUNT_MOVE_CAPABILITY } from '../providers/account-move-capability';
import { countedAccountBeforeDispatch } from '../providers/active-sessions';
import { healthIndexFor, runnerWithHealth, subjectBlocked, withAccountHealth, withoutBlocked } from '../providers/account-health-blocked';
import {
  accountBeforeDispatch,
  accountSwitchNotice,
  sessionAccountPausedUntil,
  type WorkspaceAccountChoices,
} from '../providers/plan-usage-accounts';
import { ACCOUNT_CHOICE, ACCOUNT_PINNED, type AccountRunner } from '../providers/account';
import { loginsFor, machineLoginClaimFields, noLoginHere, RUNNER_LOGINS } from '../providers/runner-logins';
import { teamCloudCredentialForEngine } from '../providers/team-cloud-key';
import { runnerAccountPausedUntil } from '../common/account-pause';
import {
  choosePoolMember,
  poolFallbackNotice,
  poolResumesAt,
  poolSwitchNotice,
  selectPoolMember,
} from '../providers/pool-select';
import { normalizeEffortForRuntimeModel } from '../common/runtime-provider';
import { worktreeOperationFenceSql } from '../common/session-inbox-fence';
import { claimMachineSelect, sessionWorkspaceMachineIdSql, workspaceMachineEnv } from '../common/session-workspace-machine';
import { sessionDiskHoldSql } from '../common/runner-disk-gate';
import { sessionDiskPressureHoldSql } from '../common/runner-disk-pressure-gate';
import { workspaceCloneHoldSql } from '../common/workspace-clone-gate';
import { claimRecordsMode, recordActualPermissionMode } from '../sessions/actual-permission-mode';
import {
  batchActiveTurns,
  overCapacityPassPendingSql,
  personWaitingSql,
  runnerActiveTurns,
  runnerBackgroundHeldSessions,
  runnerSubagentSlots,
  treeActiveTurns,
  treeCeiling,
} from '../common/session-tree-sql';
import {
  ADMIN_ONLY_PROVIDER_ERROR,
  PROVIDER_UNAVAILABLE_ERROR,
} from '../runner-api/runner-provider-support';
import { ALWAYS_ALLOWED_TOOLS, resolvePermissionMode } from '../common/permission-mode';
import { orchestrationEnabled } from '../common/orchestration-switch';
import { claimPromptSuggestions } from '../common/prompt-suggestions-switch';
import { dispatchAllowedTools } from '../common/permission-rules';
import {
  loggedRetry,
  RUNNER_POLL_TRANSACTION_MAX_WAIT_MS,
  withTransactionRetry,
} from '../common/transaction-retry';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerHints } from '../realtime/runner-hints';
import { localAuthorityBindings, sessionSourceSnapshot } from '../projects/session-source';
import { currentWatchRollout, watchClaimFields } from '../watches/watch-rollout';
import { currentWikiRollout, wikiClaimFields } from '../wiki/wiki-rollout';
import { documentsClaimFields } from '../drive/drive-switch';
import { workflowClaimFields } from '../runner-api/workflow-run';
import { branchName, LIVE_BINDING_WHERE } from '../projects/project-criterion-landing';
import { codelessClaimFields } from '../sessions/codeless-checkout';
import { sessionHandoffSeedOf } from '../sessions/session-move';
import { managedRunnerInstanceClaimable, type ManagedRunnerInstance } from '../managed-runners/managed-runner-instance';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { ownerPlanNotStarted } from '../managed-runners/managed-runner-eligibility';
import { MANAGED_RUNNER_GATE, type ManagedRunnerGate } from '../managed-runners/managed-runner-gate';
import { browserClaimFields, MANAGED_RUNNER_BROWSER_GATE, type ManagedRunnerBrowserGate } from '../managed-runners/managed-runner-browser-gate';
import { WHOSE_MACHINE } from '../managed-runners/team-machines';
import { agyHookTrustClaimFields } from '../sessions/agy-hook-trust';
import { MANAGED_RUNNER_SANDBOX_GATE, sandboxClaimFields, type ManagedRunnerSandboxGate } from '../managed-runners/managed-runner-sandbox-gate';
import { MANAGED_RUNNER_PREVIEW_GATE, previewClaimFields, type ManagedRunnerPreviewGate } from '../managed-runners/managed-runner-preview-gate';
import { MANAGED_RUNNER_SERVICES_GATE, servicesClaimFields, type ManagedRunnerServicesGate } from '../managed-runners/managed-runner-services-gate';
import { DISPATCH_PAUSED } from './dispatch-pause';
import { CLAUDE_REGION_ERROR_PREFIX, claudeRegionHold } from '../runners/runner-region';
import { holdNoticeSql } from './hold-notice';
import { openingTurnId } from '../sessions/orbit-authored-turn';
import { chatFiledItsOpening } from '../sessions/chat-opening';
import {
  runAccessLevel,
  runTrigger,
  scheduleRunAgentFields,
  scheduleRunAllowedTools,
  scheduleRunDisallowedTools,
} from '../schedules/schedule-access';
import { openingSenderOf, preferencesHolderOf, spenderOf, WORK_PEOPLE, WORK_PREFERENCES, type SpendingWork } from '../auth/work-people';
import { claimModelLogLine } from './claim-model-log';
import { claimPermissionMode, claimPermissionModeLogLine } from './claim-permission-mode';
import { sharedPoolScope, usablePoolScope, usablePoolSql } from '../providers/usable-pools';

/** What a claim attempt answers when another transaction holds the row it picked (FOR UPDATE NOWAIT, 55P03). */
const LOST_LOCK = Symbol('the claim lost the row lock');
/**
 * How long a claim goes on asking after it lost the row lock. It has no later round of its own, and the runner asks again
 * only when something says to: its next HeartbeatAck, up to 30 s away. A row held longer is left to that HeartbeatAck.
 * Between attempts the claim holds no connection and no claim lock, and each attempt is a whole transaction that reads
 * the real state again, so a pause or another claim that came meanwhile is seen.
 */
const LOST_LOCK_RETRY_MS = 5_000;
const LOST_LOCK_FIRST_WAIT_MS = 50;
const LOST_LOCK_MAX_WAIT_MS = 1_000;

/** The runner asking for work, as the claim route knows it. */
export interface ClaimingRunner {
  id: string;
  supportedProviders?: readonly AgentProvider[];
  dshUnavailable?: string | null;
  /** The managed runner instance the runner guard authorized; absent for a self-managed runner. */
  managedInstance?: ManagedRunnerInstance;
  /**
   * The request id of a claim made over the runner link (runner-api/runner-link-call.ts). A claim sent
   * again under it is answered with the session the first one claimed, while that claim stands, and
   * claims no other (trySessionClaim).
   */
  claimRequestId?: string;
  /**
   * The only sessions this claim may take: a runner draining for an update claims for the sessions whose
   * engine is running a turn on it right now, and for nothing new (runner-go drainClaimScope). Absent, the
   * claim takes any session as it always has; an empty list takes none.
   */
  onlySessionIds?: readonly string[];
  /**
   * A full runner's claim scope (runner-go sessionPool.claimScope): every slot of the runner is taken, by turns and by
   * sessions its background jobs hold, so an ordinary claim may take only the sessions named — those held by a
   * background job of their own, whose message the slot their job holds admits — and a Run now claim may take any.
   * Empty takes no ordinary claim. Absent, the claim is the runner's ordinary one. Sent only to a server whose heartbeat
   * answer says `capacityClaims`.
   */
  fullScope?: readonly string[];
  /**
   * The sessions whose engine runs on this runner now (runner-go sessionPool.residentEngineSessionIDs): a claim of one
   * hands its turn to that engine rather than spawning one, so the claim's mode is not recorded over what a Claude
   * engine reported (claimRecordsMode). Absent from an older runner, which the claim reads as none running.
   */
  residentEngines?: readonly string[];
}

/**
 * Session claim queue backed by the `Session` table. A runner asks for the PENDING
 * sessions assigned to it once a hint says one waits; claims are atomic via `FOR UPDATE SKIP LOCKED`
 * and gated, server-side, on the runner's `maxConcurrent` active turns. Warm/cold
 * idle runtimes are retained independently and do not consume that limit.
 */
@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    /**
     * An account pool's quota, from the cache the provider pickers fill. Nest always provides it
     * (QueueModule imports ProvidersModule); optional only for the specs that construct this service
     * directly, none of whose sessions names a pool.
     */
    private readonly planUsage?: ProviderPlanUsageService,
    /** The managed runner switch: while it is off a managed runner's drain does not hold its claims back. */
    @Optional() @Inject(MANAGED_RUNNER_GATE) private readonly managedGate?: ManagedRunnerGate,
    /** The runner link's hints (realtime/runner-hints.ts); absent in the specs that build this service by hand. */
    @Optional() private readonly hints?: RunnerHints,
    /** The browser switch, said on every claim (browserClaimFields); absent in the specs that build this by hand: off. */
    @Optional() @Inject(MANAGED_RUNNER_BROWSER_GATE) private readonly browserGate?: ManagedRunnerBrowserGate,
    /** The sandbox switch, said on every claim (sandboxClaimFields); absent in the specs that build this by hand: off. */
    @Optional() @Inject(MANAGED_RUNNER_SANDBOX_GATE) private readonly sandboxGate?: ManagedRunnerSandboxGate,
    /** The preview switch, said on every claim (previewClaimFields); absent in the specs that build this by hand: off. */
    @Optional() @Inject(MANAGED_RUNNER_PREVIEW_GATE) private readonly previewGate?: ManagedRunnerPreviewGate,
    /** The hosted services switch, said on every claim (servicesClaimFields); absent in the specs that build this by hand: off. */
    @Optional() @Inject(MANAGED_RUNNER_SERVICES_GATE) private readonly servicesGate?: ManagedRunnerServicesGate,
  ) {}

  /**
   * After a session transitions to PENDING, or a slot it waits for frees up: hint the runner the session is queued for
   * over the runner link (one claim hint per runner named; null names none). Called after the commit, like every wake.
   */
  notifySessionQueued(runners: string | readonly string[] | null): void {
    for (const runnerId of typeof runners === 'string' ? [runners] : runners ?? []) this.hints?.claim(runnerId);
  }

  /**
   * `hungUp` is the runner's connection closing. A claim committed after it moves the row
   * PENDING -> RUNNING for a process that is no longer listening: nobody takes it over, and nothing
   * on this side ever puts it back. On 2026-10-03 a claim a self-updating runner had left open
   * claimed a task's session 4s after the runner re-executed, and it read "Starting" for 15
   * minutes — until an unrelated failed claim made the new process reconcile.
   */
  async claimSessionForRunner(runner: ClaimingRunner, hungUp?: AbortSignal): Promise<ClaimedSession | null> {
    const lockDeadline = Date.now() + LOST_LOCK_RETRY_MS;
    let lockWait = LOST_LOCK_FIRST_WAIT_MS;
    for (;;) {
      if (hungUp?.aborted) return null;
      const job = await this.trySessionClaim(runner, hungUp);
      if (job !== LOST_LOCK) return job;
      if (Date.now() >= lockDeadline) return null;
      await delay(lockWait, undefined, { signal: hungUp }).catch(() => undefined);
      lockWait = Math.min(lockWait * 2, LOST_LOCK_MAX_WAIT_MS);
    }
  }

  /** Evaluate pauses before the short global claim lock. The inbox rechecks after claim,
   * so a concurrent pause cannot leak a new turn; paused rows never occupy runner capacity.
   * `dshUnavailable` is why a runner that declares dsh cannot start it (dshRuntimeUnavailable):
   * its dsh rows are held with that notice too, until a heartbeat reports the CLI ready.
   *
   * A session runs on its own engine (Session.engine, or the old rules for a row without one), and a
   * credential that engine cannot run — a key whose protocol was changed under it, a key that is not a
   * DeepSeek key under a DeepSeek Harness session, a Claude subscription token under OpenCode — holds
   * it here with PROVIDER_ENGINE_INCOMPATIBLE's message rather than letting the claim hand the runner
   * another CLI's job (docs/provider-engine-contract.md §4.1). The claim clears it like every hold.
   *
   * An Anthropic-bound Claude session — Claude Code on its own sign-in, an Anthropic key or a Claude pool — on a runner
   * whose Claude connection is in a region Anthropic does not offer Claude in is held too, with the refusal sentence
   * (claudeRegionHold, docs/claude-region-check-contract.md §8, §11). Nobody has to release it: it is asked again at
   * every claim, so an allowed check, a blocked verdict 24 hours old, a non-Anthropic key or another machine lets the
   * next claim take it. The runner's row is read through each session's, so a runner with nothing pending is never
   * read, and one that does not declare claude-region/v1 never holds anything. */
  private async pausedPendingSessions(runnerId: string, dshUnavailable?: string | null): Promise<string[]> {
    const now = new Date();
    // A team's work this runner does not take: it is a member's own, and not open to the rest or no longer added.
    const refused = await this.prisma.$queryRaw<Array<{ id: string; error: string | null; hold: string }>>(Prisma.sql`
      SELECT s."id"::text AS "id", s."error", ${runnerHoldSql(Prisma.sql`${runnerId}::uuid`, 's')} AS "hold"
        FROM "session" s
       WHERE s."assigned_runner_id" = ${runnerId}::uuid AND ${sessionHeldSql('s')} AND s."turn_state" = 'QUEUED'
         AND s."kind" = 'CONVERSATION' AND s."cancel_requested_at" IS NULL
         AND NOT ${runnerTakesSessionSql(Prisma.sql`${runnerId}::uuid`, 's')}`);
    const pending = await this.prisma.session.findMany({
      where: {
        // Queued: the turn state QUEUED (what PENDING said), as the claim SQL reads it.
        assignedRunnerId: runnerId, AND: [turnStateFilter(['QUEUED'])], cancelRequestedAt: null,
        // The claim SQL's own filter: a LANDING row is never claimed, so it is never held either.
        sessionKind: 'CONVERSATION',
        OR: [
          { providerBuiltin: false },
          { assignedRunner: { accountPauses: { not: Prisma.DbNull } } },
          ...(dshUnavailable
            ? [{ provider: AgentProvider.DSH, providerBuiltin: true }, { engine: AgentProvider.DSH }]
            : []),
          // An OpenCode session on one of the owner's configured keys (shared `openCodeKeys`).
          { provider: AgentProvider.OPENCODE, model: { startsWith: 'orbit-' } },
          // Claude Code on its own sign-in, where the region check may hold it: on a runner whose stored verdict is
          // blocked, or waiting with a region sentence already (claudeRegionHold). Keys and pools are read above.
          { provider: AgentProvider.CLAUDE, providerBuiltin: true, assignedRunner: { region: { path: ['verdict'], equals: 'blocked' } } },
          { provider: AgentProvider.CLAUDE, providerBuiltin: true, error: { startsWith: CLAUDE_REGION_ERROR_PREFIX } },
          // Claude Code on its own sign-in, on a runner where a Set as default swap is pending (claude-account-swap.ts).
          { provider: AgentProvider.CLAUDE, providerBuiltin: true, assignedRunner: { claudeAccountSwapStatus: 'pending' } },
          // A team's on an engine's own sign-in, which has to be its requester's (runner-logins.ts).
          { providerBuiltin: true, owner: { kind: 'TEAM' } },
        ],
      },
      select: {
        id: true, ownerId: true, ...WORK_PEOPLE, provider: true, providerBuiltin: true, engine: true, error: true, model: true,
        // The claim the runner last refused, if it refused one (claudeRegionHold).
        runClaimedAt: true,
        env: true,
        codexAccount: true, codexAccountPinned: true, claudeAccount: true, claudeAccountPinned: true,
        antigravityAccount: true, antigravityAccountPinned: true, kimiAccount: true, kimiAccountPinned: true,
        cursorAccount: true, cursorAccountPinned: true,
        workspace: {
          select: { env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true },
        },
        workspaceMachine: { select: { env: true } },
        assignedRunner: {
          select: {
            engines: true, accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true, ...RUNNER_LOGINS,
            // What the region check holds a session on, and the name its sentence gives the machine.
            name: true, displayName: true, region: true,
            // The Set as default swap pending there, if one is, and the account it makes the Default.
            claudeAccountSwapStatus: true, claudeAccountSwapAccount: true,
          },
        },
      },
    });
    const blocked: string[] = [];
    const hold = async (session: { id: string; error: string | null }, error: string) => {
      blocked.push(session.id);
      if (session.error === error) return;
      const updated = await this.prisma.session.updateMany({
        where: { id: session.id, ...turnStateFilter(['QUEUED']) }, data: { error },
      });
      if (updated.count) this.realtime.publishSessionUpdated(session.id);
    };
    for (const session of refused) await hold(session, session.hold);
    const poolPauses = new Map<string, Date | null>();
    // Each owner's account health, read once and only for a paused session that may move: the move the claim
    // makes passes over an account health takes out (accountsForClaim), so the one asked about here must too.
    const health = new Map<string, Awaited<ReturnType<typeof healthIndexFor>>>();
    for (const session of pending) {
      if (blocked.includes(session.id)) continue;
      const runner = session.assignedRunner && loginsFor(session.assignedRunner, session);
      // A pending Set as default for Claude Code holds back the sessions on either of its accounts: a claim now would
      // start one in the folder that is about to change. It writes no notice; the swap ends within minutes, and a
      // session it held is woken then.
      if (runner && claudeSwapHoldsSession(session, runner)) {
        blocked.push(session.id);
        continue;
      }
      let until = runner ? sessionAccountPausedUntil(session, session.workspace, runner, now) : null;
      const slug = session.provider;
      // The engine it runs on: its own, else — for a row an older replica wrote — the old rules'.
      let engine = recordedEngine(session.engine);
      let unavailable = false;
      // Why its credential cannot run on that engine, when it cannot.
      let incompatible: string | null = null;
      // What an unavailable session waits with: a member's session on a shared provider is told who can
      // run it (ADMIN_ONLY_PROVIDER_ERROR) rather than to check a configuration that is not theirs.
      let unavailableError = PROVIDER_UNAVAILABLE_ERROR;
      // The credential it spends, as far as the region check asks (credentialIsAnthropicBound).
      let credential: AnthropicBoundCredential | null = null;
      if (until && runner && isAccountEngine(slug)) {
        const canMove = runner.capabilities.includes(ACCOUNT_MOVE_CAPABILITY[slug]);
        if (canMove && !health.has(session.ownerId)) {
          health.set(session.ownerId, await healthIndexFor(this.prisma, session.ownerId, now));
        }
        const move = canMove && accountBeforeDispatch(slug, {
          account: session[ACCOUNT_CHOICE[slug]],
          pinned: session[ACCOUNT_PINNED[slug]],
        }, session.workspace, runnerWithHealth(runner, runnerId, health.get(session.ownerId), now), now, session.model);
        // Off a Default its owner removed from Orbit the move is to Automatic's pick even when that is
        // paused too — every account left is — and the session waits for it.
        if (move && !runnerAccountPausedUntil(runner.accountPauses, slug, move.to, now)) until = null;
      }
      if (!isBuiltinProvider(slug, session.providerBuiltin) && slug) {
        // The key it names, or the one a retired name of it resolves to (migration 0415).
        const provider = await keyRowForSlug(this.prisma, session.ownerId, slug);
        const poolEngine = provider ? null : await accountPoolRuntime(this.prisma, session.ownerId, slug);
        engine ??= provider ? keyRowEngine(provider.runtime) : poolEngine;
        unavailable = provider ? !provider.enabled || !keyRowEngine(provider.runtime) : !poolEngine;
        credential = provider
          ? { kind: 'key', presetSlug: provider.presetSlug ?? null, baseUrl: provider.baseUrl }
          : poolEngine ? { kind: 'pool', engine: poolEngine } : null;
        if (unavailable && !provider && await adminOnlyProviderRefusal(this.prisma, session.ownerId, slug)) {
          unavailableError = ADMIN_ONLY_PROVIDER_ERROR;
        }
        if (!unavailable && engine) {
          const engines = provider
            ? credentialEngines(keyCredential(provider), engineTableOptions(provider.baseUrl))
            : credentialEngines({
                kind: 'pool',
                engine: poolEngine!,
                ownLogin: poolEngine === AgentProvider.CODEX && (await isOwnCodexLoginPool(this.prisma, session.ownerId, slug)),
              }, poolTableOptions());
          if (!engines.includes(engine)) incompatible = engineIncompatibleMessage(slug, engine, engines);
          // A key whose model list is empty holds it too, until its owner adds one: the build after the claim
          // would refuse it (PROVIDER_NO_MODELS).
          else if (provider && keyHasNoModelFor(engine, provider)) incompatible = noModelsRefusal(provider.slug);
        }
        const person = spenderOf(session);
        const key = `${session.ownerId}:${person}:${slug}`;
        if (!poolPauses.has(key)) poolPauses.set(key, await this.accountPoolPausedUntil(session.ownerId, slug, now, this.prisma, person));
        until = poolPauses.get(key) ?? null;
      } else {
        // A built-in credential runs its own engine only.
        const builtin = builtinSessionEngine(slug, session.providerBuiltin);
        // Orbit models turned off on this server.
        if (slug === ORBIT_MODELS_PROVIDER_SLUG && !orbitModelsEnabled()) unavailable = true;
        engine ??= builtin;
        if (engine && builtin && engine !== builtin) incompatible = engineIncompatibleMessage(slug, engine, [builtin]);
        // Claude Code's own sign-in talks to Anthropic; every other built-in credential runs another engine.
        if (builtin === AgentProvider.CLAUDE) credential = { kind: 'login', engine: AgentProvider.CLAUDE };
      }
      // Why it has no sign-in to run on there: its requester is not signed in (runner-logins.ts).
      // On the Team Cloud Machine, a built-in engine session starts by itself once the team has an enabled key or pool for it.
      let noLogin = await this.loginHold(session, engine, runner, now);
      if (noLogin && session.assignedRunner?.managedRunner?.teamShared && engine && isBuiltinProvider(slug, session.providerBuiltin)) {
        const teamCred = await teamCloudCredentialForEngine(this.prisma, session.ownerId, engine, session.model, spenderOf(session), now);
        if (teamCred) {
          noLogin = null;
          credential = teamCred.kind === 'key'
            ? { kind: 'key', presetSlug: teamCred.row.presetSlug ?? null, baseUrl: teamCred.row.baseUrl }
            : { kind: 'pool', engine: teamCred.engine };
          if (teamCred.kind === 'pool') {
            const person = spenderOf(session);
            const key = `${session.ownerId}:${person}:${teamCred.slug}`;
            if (!poolPauses.has(key)) poolPauses.set(key, await this.accountPoolPausedUntil(session.ownerId, teamCred.slug, now, this.prisma, person));
            until = poolPauses.get(key) ?? null;
          }
        }
      }
      // Only Claude Code (⑥), only on a credential that talks to Anthropic (①), only on a runner that checks (⑤).
      const regionHeld = runner && engine === AgentProvider.CLAUDE && credential && credentialIsAnthropicBound(credential)
        ? claudeRegionHold(runner, session, now)
        : null;
      const dshHeld = !!dshUnavailable && engine === AgentProvider.DSH;
      // The key an OpenCode model names has to be there to run it on: gone, disabled or not one
      // OpenCode may spend, the session waits with the same reason a configured provider's does,
      // rather than being claimed and refused by resolveProviderExec.
      const openCodeKey = slug === AgentProvider.OPENCODE ? openCodeKeyOf(session.model) : null;
      if (openCodeKey) {
        const row = await this.prisma.modelProvider.findFirst({
          where: { slug: openCodeKey.slug, ...(await usableProviderScope(this.prisma, session.ownerId)) },
          select: { enabled: true, runtime: true, apiKeyEnc: true },
        });
        unavailable = !row || !runsOnOpenCode(row);
        if (!row && await adminOnlyProviderRefusal(this.prisma, session.ownerId, openCodeKey.slug)) {
          unavailableError = ADMIN_ONLY_PROVIDER_ERROR;
        }
      }
      if (!until && !unavailable && !incompatible && !noLogin && !regionHeld && !dshHeld) continue;
      // A credential that cannot run says so first; the region before a pause, which only waits out a time.
      await hold(session, (unavailable ? unavailableError : incompatible ?? noLogin ?? regionHeld)
        ?? (until ? `Account paused until ${until.toISOString()}` : dshUnavailable!));
    }
    return blocked;
  }

  /** The mapping row under FOR SHARE, and whether `instance` may still be handed work. */
  private async managedInstanceClaimable(tx: Prisma.TransactionClient, instance: ManagedRunnerInstance): Promise<boolean> {
    const [mapping] = await tx.$queryRaw<Array<{
      id: string;
      ownerId: string;
      generation: number;
      podUid: string | null;
      managementState: ManagedRunnerManagementState;
    }>>`SELECT id::text AS id, owner_id::text AS "ownerId", generation, pod_uid AS "podUid", management_state::text AS "managementState"
        FROM managed_runner WHERE id = ${instance.mappingId}::uuid FOR SHARE`;
    // The switch decides only whether a drain holds claims back; a service built without the gate
    // (specs that construct it by hand) holds them back, as before management could be off.
    if (!managedRunnerInstanceClaimable(mapping ?? null, instance, this.managedGate?.enabled ?? true)) return false;
    if (mapping && billingEnabled() && billingLimitsEnforced() && await ownerPlanNotStarted(tx, mapping.ownerId)) return false;
    return true;
  }

  private async trySessionClaim(
    runner: ClaimingRunner,
    hungUp?: AbortSignal,
  ): Promise<ClaimedSession | typeof LOST_LOCK | null> {
    const supportsOpenCode = runner.supportedProviders?.includes(AgentProvider.OPENCODE) ?? false;
    const supportsAntigravity = runner.supportedProviders?.includes(AgentProvider.ANTIGRAVITY) ?? false;
    // A runner that declares dsh but whose engine report does not show the CLI ready
    // (RunnerApiController.claim, dshRuntimeUnavailable) is withheld dsh rows like one that does not.
    const supportsDsh = (runner.supportedProviders?.includes(AgentProvider.DSH) ?? false) && !runner.dshUnavailable;
    // Cursor CLI: the route keeps it in the request's declaration only when the runner's persisted
    // heartbeat declares it too (RunnerApiController.claim); the statement below asks the heartbeat again.
    const supportsGrok = runner.supportedProviders?.includes(AgentProvider.GROK) ?? false;
    const supportsCursor = runner.supportedProviders?.includes(AgentProvider.CURSOR) ?? false;
    const supportsPi = runner.supportedProviders?.includes(AgentProvider.PI) ?? false;
    const paused = await this.pausedPendingSessions(runner.id, runner.dshUnavailable);
    // Atomically claim one PENDING session assigned to this runner. The runner id
    // must be cast to ::uuid: Prisma binds template params as text, and Postgres
    // has no `uuid = text` operator (claim silently fails otherwise — 42883).
    // Serialize the short count+claim critical section across API replicas. Row locking
    // only the candidate is insufficient: two concurrent statements can lock different
    // PENDING rows, both observe the same RUNNING count, and over-claim the final slot.
    // The global transaction-scoped advisory lock also makes a batch cap spanning several
    // runners authoritative. buildSession deliberately stays outside this short lock.
    //
    // Uses FOR UPDATE NOWAIT: when a concurrent transaction (e.g. activateLeases) holds
    // a row lock on the candidate, Postgres immediately raises lock_not_available (55P03)
    // instead of silently skipping the row (SKIP LOCKED) or blocking. The catch clause
    // returns LOST_LOCK so the outer claimSessionForRunner loop retries; this prevents
    // lock storms from starving new sessions indefinitely.
    try {
    // Retried whole. A claim is a compare-and-set on rows this closure locks and re-reads: an
    // attempt the server discarded claimed nothing, so a re-run competes from the real state. The
    // claimed session is only handed to the runner once this returns.
      const rows = await withTransactionRetry(this.prisma, async (tx) => {
        // pg_advisory_xact_lock returns PostgreSQL void, which queryRaw cannot deserialize;
        // executeRaw deliberately discards that result (same pattern as pg_notify).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1330792788, 1)`;
        // Migrations 0080, 0367, 0377 and 0426 install database triggers so an older apiserver replica
        // cannot claim OpenCode, Antigravity, dsh or Cursor CLI as Claude during a rolling control-plane
        // deploy (0372 widened the Antigravity one to the configured rows that borrow it). These
        // transaction-local capabilities are the positive signal that lets only the new, capable
        // path pass. One statement sets them all inside the global claim lock above.
        //
        // One more (migration 0414) says this claim reads the session's recorded engine: without it
        // the database refuses to let a transaction claim a session that has one, which is what keeps an
        // older replica — which would derive the engine from the slug — off them (§5.2).
        await tx.$executeRaw`SELECT set_config('orbit.runner_supports_opencode', ${supportsOpenCode ? '1' : '0'}, true), set_config('orbit.runner_supports_antigravity', ${supportsAntigravity ? '1' : '0'}, true), set_config('orbit.runner_supports_dsh', ${supportsDsh ? '1' : '0'}, true), set_config('orbit.runner_supports_grok', ${supportsGrok ? '1' : '0'}, true), set_config('orbit.runner_supports_cursor', ${supportsCursor ? '1' : '0'}, true), set_config('orbit.runner_supports_pi', ${supportsPi ? '1' : '0'}, true), set_config('orbit.claim_reads_session_engine', '1', true)`;
        // Asked again here, after the waits for a connection and for the lock above (up to 20s
        // under a busy pool): the runner may have hung up during them.
        if (hungUp?.aborted) return [];
        // A managed runner is handed work only while the instance that asked is still the one the
        // manager authorizes, and not draining (managed-runner-instance.ts). The guard answered before
        // the waits above; this answers at the claim itself. FOR SHARE: a fencing or generation
        // advance that committed first is seen here, and one that comes later waits for this claim.
        if (runner.managedInstance && !(await this.managedInstanceClaimable(tx, runner.managedInstance))) return [];
        // A link claim sent again under the request id of one that claimed — its answer lost, or a
        // gateway retrying it on another replica — is answered with that claim's session while the
        // claim stands, the session still in flight (RUNNING) under the id it recorded, and claims no other.
        // Read under the claim lock, so a first attempt and its repeat running at once claim one
        // session between them. The dispatch pause does not hold it: that session was handed out
        // before the pause took effect, and a cut-over waits for what it runs.
        if (runner.claimRequestId) {
          const replayed = await tx.$queryRaw<Array<{
            id: string; engine: string | null; provider: string; providerBuiltin: boolean; ownerId: string;
          }>>`
            SELECT id, engine, provider, provider_builtin AS "providerBuiltin", owner_id::text AS "ownerId"
            FROM "session"
            WHERE "assigned_runner_id" = ${runner.id}::uuid
              AND "claim_request_id" = ${runner.claimRequestId}
              AND ${sessionHeldSql('"session"')}
              AND "turn_state" = 'IN_FLIGHT'
          `;
          if (replayed.length > 0) return replayed;
        }
        // Prisma.sql rather than a bare tagged template so the cap fragments below are the
        // SAME SQL the session list uses to explain a queued row. Written twice they drift,
        // and a UI that names the wrong gate is worse than one that names none.
        const runnerId = Prisma.sql`${runner.id}::uuid`;
        const scopedClaim = runner.onlySessionIds !== undefined;
        // `overflow` is Run now's claim (sessions/run-now.ts): of the sessions holding a pass for a queued message,
        // one the three slot gates hold back. Every other condition below is the same for both, so nothing but the slot
        // gates is lifted.
        const claimOne = (overflow: boolean) => tx.$queryRaw<Array<{
          id: string; engine: string | null; provider: string; providerBuiltin: boolean; ownerId: string;
        }>>(Prisma.sql`
        -- Fairness counts all active turns in each queued tree, including on other runners.
        -- Materialize one indexed count per distinct tree before joining it to claim candidates.
        WITH tree_load AS MATERIALIZED (
          SELECT queued_tree."root_session_id", load.active_turns
          FROM (
            SELECT DISTINCT queued."root_session_id"
            FROM "session" queued
            WHERE queued."assigned_runner_id" = ${runnerId}
              AND ${sessionHeldSql('queued')}
              AND queued."turn_state" = 'QUEUED'
              AND queued."root_session_id" IS NOT NULL
          ) queued_tree
          CROSS JOIN LATERAL (
            SELECT count(*) AS active_turns FROM "session" busy
            WHERE busy."root_session_id" = queued_tree."root_session_id"
              AND ${sessionHeldSql('busy')}
              AND busy."turn_state" = 'IN_FLIGHT'
          ) load
        ),
        -- The members of a team with work queued here: how many turns each has running on this runner, and when one was
        -- last started for them. In a personal account the one who asked is the account itself, and no row is made.
        requester_load AS MATERIALIZED (
          SELECT asked."requested_by_id", running.active_turns, started.claimed_at
          FROM (
            SELECT DISTINCT queued."requested_by_id"
            FROM "session" queued
            WHERE queued."assigned_runner_id" = ${runnerId}
              AND ${sessionHeldSql('queued')}
              AND queued."turn_state" = 'QUEUED'
              AND queued."requested_by_id" <> queued."owner_id"
          ) asked
          CROSS JOIN LATERAL (
            SELECT count(*) AS active_turns FROM "session" busy
            WHERE busy."assigned_runner_id" = ${runnerId}
              AND busy."requested_by_id" = asked."requested_by_id"
              AND busy."requested_by_id" <> busy."owner_id"
              AND ${sessionHeldSql('busy')}
              AND busy."turn_state" = 'IN_FLIGHT'
          ) running
          CROSS JOIN LATERAL (
            -- session_requester_claimed_idx (migration 2411), whose predicate this repeats.
            SELECT max(claimed."run_claimed_at") AS claimed_at FROM "session" claimed
            WHERE claimed."assigned_runner_id" = ${runnerId}
              AND claimed."requested_by_id" = asked."requested_by_id"
              AND claimed."requested_by_id" <> claimed."owner_id"
          ) started
        )
        UPDATE "session" SET
          -- QUEUED to IN_FLIGHT (docs/session-status-retirement-plan.md §1.4). The engine claim guards (migration 1641)
          -- test exactly this transition.
          "turn_state" = 'IN_FLIGHT',
          -- The pass is spent by whichever claim starts its turn. An overflow claim keeps it, so the RUNNING row says
          -- it runs over the limit until that turn ends (turnComplete clears it); an ordinary one started the turn in
          -- a slot of its own and clears it.
          "over_capacity_turn_id" = CASE WHEN ${overflow}::boolean THEN "over_capacity_turn_id" ELSE NULL END,
          -- A stall this claim just disproved. Both markers are written by a preflight that saw a
          -- runner unable to drive the row and had nothing else to say why it sat there; the row
          -- being claimed IS the answer, so leaving the text behind would make a running session
          -- read as blocked on the machine that is running it.
          -- The hold notices (queue/hold-notice.ts), the one list a payload's waitingOn HOLD reads too.
          error = CASE
            WHEN ${holdNoticeSql(Prisma.sql`error`)} THEN NULL
            ELSE error
          END,
          "started_at" = COALESCE("started_at", now()),
          "last_turn_at" = now(),
          -- A claim hands this run to a runner; the runtime that will serve it does not exist
          -- yet (cold spawn) or has not been handed the turn yet (warm reuse). Either way the
          -- engine has not spoken for THIS run, which is what the column means — so every
          -- claim clears it and the next engine-produced event stamps it again. Deliberately
          -- unconditional: COALESCE here would leave a resumed session permanently reading
          -- "ready" and hide exactly the cold-start it exists to show.
          "engine_started_at" = NULL,
          -- A phase belongs to a run, and this claim starts a new one. Cleared unconditionally
          -- for the same reason as the column above: a resumed session must not inherit what the
          -- previous run's engine happened to be doing when it stopped.
          "engine_phase" = NULL,
          -- The wait this claim starts is measured from here (0254). Unlike last_turn_at, which
          -- ingest moves on every event carrying a turn id, nothing else writes it, save the
          -- re-delivery of a turn a runner stop cut before its engine spoke (dequeueTurn), where the
          -- run's wait starts again.
          "run_claimed_at" = now(),
          -- Which link request made this claim (the replay above); NULL for one made over HTTPS, so a
          -- request id an earlier claim of this session recorded can never answer for this one.
          "claim_request_id" = ${runner.claimRequestId ?? null},
          "engine_phase_since" = NULL,
          -- The machine it runs on (docs/workspace-machines-design.md §3.1 item 2). A row an N-1 replica inserted without
          -- one is stamped here, from its workspace's active machine row on the runner claiming it — never from the legacy
          -- workspace columns, which a reorder moves. At most one row matches (workspace_machine_active_pair_key).
          "workspace_machine_id" = ${sessionWorkspaceMachineIdSql(Prisma.sql`"session"`)},
          "updated_at" = now()
        WHERE id = (
          SELECT s.id FROM "session" s
          LEFT JOIN tree_load ON tree_load."root_session_id" = s."root_session_id"
          LEFT JOIN requester_load ON requester_load."requested_by_id" = s."requested_by_id"
            AND s."requested_by_id" <> s."owner_id"
          WHERE ${sessionHeldSql('s')}
            AND s."turn_state" = 'QUEUED'
            AND s."kind" = 'CONVERSATION'
            -- The runner dispatch pause (dispatch-pause.ts): while an administrator holds it, nothing is
            -- claimed. Read after the claim lock above, which the switch takes too, so a pause that has
            -- been answered is one every later claim sees.
            AND NOT ${DISPATCH_PAUSED}
            AND NOT (s.id = ANY(${paused}::uuid[]))
            -- A runner draining for an update names the sessions whose engine it is running a turn for
            -- (ClaimingRunner.onlySessionIds): a message queued to one of those moved its row to PENDING,
            -- and this claim makes it RUNNING again. No other session is claimed while it drains.
            AND (${runner.onlySessionIds ? [...runner.onlySessionIds] : null}::uuid[] IS NULL
              OR s.id = ANY(${runner.onlySessionIds ? [...runner.onlySessionIds] : null}::uuid[]))
            -- A full runner names the only sessions an ordinary claim may take (ClaimingRunner.fullScope): it would
            -- have to hand any other back. Run now's overflow claim is not held to it.
            AND (${overflow}::boolean
              OR ${runner.fullScope ? [...runner.fullScope] : null}::uuid[] IS NULL
              OR s.id = ANY(${runner.fullScope ? [...runner.fullScope] : null}::uuid[]))
            AND s."cancel_requested_at" IS NULL
            AND s."assigned_runner_id" = ${runnerId}
            -- Settings › Translation (sessions/turn-translation.ts): a new or revived session whose only
            -- work is the owner's message, HELD while it is translated or after its translation failed,
            -- waits for that message. Releasing it wakes the queue again.
            AND NOT (
              EXISTS (SELECT 1 FROM "conversation_turn" held
                       WHERE held."session_id" = s.id AND held."status" = 'HELD')
              AND NOT EXISTS (SELECT 1 FROM "conversation_turn" work
                               WHERE work."session_id" = s.id AND work."status" IN ('PENDING', 'IN_FLIGHT'))
            )
            -- An unresolved/disabled configured identity must never become a Claude job. A shared
            -- provider resolves for an admin's session only (usableProviderScope): a member's is never claimed.
            --
            -- A session with a recorded engine is claimed on a credential that engine can spend
            -- (docs/provider-engine-contract.md §5.6): its own sign-in on the runner (or OpenCode's own
            -- configuration), the built-in dsh, an enabled key on a protocol the engine may speak, or an
            -- account pool made on it. Whether a key is DeepSeek's, or a Claude subscription token, is the
            -- application's to judge (pausedPendingSessions holds those). One without is judged by the
            -- rule that wrote it.
            AND (
              (s."engine" IS NOT NULL AND (
                (s.provider = s."engine" AND (
                  s.provider IN ('claude', 'codex', 'opencode', 'antigravity', 'cursor', 'grok', 'pi')
                  OR (s."provider_builtin" AND s.provider = 'kimi')
                ))
                -- Orbit's own models, which OpenCode runs, while they are on (docs/orbit-models-design.md §5.1).
                OR (${orbitModelsEnabled()} AND s."engine" = 'opencode' AND s.provider = ${ORBIT_MODELS_PROVIDER_SLUG})
                OR (s."engine" = 'dsh' AND s.provider = 'dsh' AND s."provider_builtin")
                OR (NOT s."provider_builtin" AND (
                  EXISTS (
                    SELECT 1 FROM "model_provider" mp
                    -- The key the slug names, or the one a retired name of it resolves to (0415).
                    WHERE (mp.slug = s.provider OR mp.id = (
                            SELECT a.provider_id FROM "provider_slug_alias" a WHERE a.slug = s.provider))
                      AND mp.enabled
                      AND mp.runtime = ANY(CASE s."engine"
                        -- Claude Code also runs an OpenAI or OpenAI-compatible key, through /api/gw/anthropic, with the
                        -- deployment flag on.
                        WHEN 'claude' THEN CASE WHEN ${anthropicGatewayEnabled()}
                          THEN ARRAY['claude', 'dsh', 'codex', 'kimi', 'grok'] ELSE ARRAY['claude', 'dsh'] END
                        WHEN 'dsh' THEN ARRAY['claude', 'dsh']
                        WHEN 'codex' THEN ARRAY['codex', 'grok']
                        WHEN 'opencode' THEN ARRAY['claude', 'codex', 'kimi', 'antigravity', 'dsh', 'grok']
                        WHEN 'pi' THEN ARRAY['claude', 'codex', 'kimi', 'antigravity', 'dsh', 'grok']
                        ELSE ARRAY[s."engine"]
                      END)
                      AND ${usableProviderSql('mp', Prisma.raw('s.owner_id'))}
                  ) OR EXISTS (
                    SELECT 1 FROM "provider_pool" pp
                    WHERE pp.slug = s.provider AND ((pp.engine = s."engine"
                      AND ${usablePoolSql('pp', Prisma.raw('s.owner_id'))})
                    -- Claude Code on a Codex pool of the owner's own, never a shared one, through /api/gw/anthropic,
                    -- with ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY on.
                    OR (${claudeCodexLoginEnabled()} AND s."engine" = 'claude' AND pp.engine = 'codex'
                      AND pp.owner_id = s.owner_id AND NOT pp.shared))
                  )
                ))
              ))
              OR (s."engine" IS NULL AND (
                COALESCE(s.provider, 'claude') IN ('claude', 'codex', 'opencode', 'antigravity', 'cursor', 'grok', 'pi')
                OR (s."provider_builtin" AND s.provider IN ('kimi', 'dsh'))
                OR (NOT s."provider_builtin" AND (
                  EXISTS (
                    SELECT 1 FROM "model_provider" mp
                    WHERE mp.slug = s.provider AND mp.enabled
                      AND mp.runtime IN ('claude', 'codex', 'kimi', 'antigravity', 'dsh')
                      AND ${usableProviderSql('mp', Prisma.raw('s.owner_id'))}
                  ) OR EXISTS (
                    SELECT 1 FROM "provider_pool" pp
                    WHERE pp.slug = s.provider AND ${usablePoolSql('pp', Prisma.raw('s.owner_id'))}
                  )
                ))
              ))
            )
            -- Both the request and the heartbeat must declare Harness, for a session recorded on it
            -- whatever key it spends, and for one without an engine by the old rule. The database
            -- trigger repeats this so a legacy API transaction cannot bypass the capability gate.
            AND (
              NOT (
                (s."engine" IS NOT NULL AND s."engine" = 'dsh')
                OR (s."engine" IS NULL AND ((s.provider = 'dsh' AND s."provider_builtin") OR EXISTS (
                  SELECT 1 FROM "model_provider" mp
                  WHERE NOT s."provider_builtin" AND mp.slug = s.provider AND mp.runtime = 'dsh'
                    AND ${usableProviderSql('mp', Prisma.raw('s.owner_id'))}
                )))
              ) OR (${supportsDsh} AND EXISTS (
                SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                  AND r."capabilities_reported_at" IS NOT NULL
                  AND 'provider:dsh' = ANY(r.capabilities)
              ))
            )
            -- Cursor CLI the same way (migration 0426): the request and the persisted heartbeat both
            -- declare it, for a session recorded on it whatever credential it spends, and for one
            -- without an engine named cursor, which since 0426 only the built-in can be.
            AND (
              COALESCE(s."engine", s.provider, 'claude') <> 'cursor'
              OR (${supportsCursor} AND EXISTS (
                SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                  AND r."capabilities_reported_at" IS NOT NULL
                  AND 'provider:cursor' = ANY(r.capabilities)
              ))
            )
            AND (
              COALESCE(s."engine", s.provider, 'claude') <> 'grok'
              OR (${supportsGrok} AND EXISTS (
                SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                  AND r."capabilities_reported_at" IS NOT NULL
                  AND 'provider:grok' = ANY(r.capabilities)
              ))
            )
            AND (
              COALESCE(s."engine", s.provider, 'claude') <> 'pi'
              OR (${supportsPi} AND EXISTS (
                SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                  AND r."capabilities_reported_at" IS NOT NULL
                  AND 'provider:pi' = ANY(r.capabilities)
              ))
            )
            -- An Ask (migration 0850) only to a runner whose heartbeat declares help-ask/v1: one that does not would
            -- start it in its default folder with every tool, instead of read-only among the help articles.
            AND (
              s."help_ask" IS NULL
              OR EXISTS (
                SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                  AND ${HELP_ASK_V1} = ANY(r.capabilities)
              )
            )
            -- A session of the owner's Drive-chat workspace (migration 2047, docs/drive-chat-runs-on-cloud.md S7e) only to
            -- a runner whose heartbeat declares drive-chat-cwd/v1, as the Ask is gated: an older one would make the
            -- drive's mount point when the drive is not mounted, and load engine project config from the drive. It
            -- waits, queued, for the runner's next report of a newer image.
            AND NOT EXISTS (
              SELECT 1 FROM "workspace" dw
               WHERE dw.id = s."workspace_id" AND dw."system_purpose" IS NOT NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                     AND ${DRIVE_CHAT_CWD_V1} = ANY(r.capabilities)
                 )
            )
            -- Legacy runners treat an unknown provider as Claude. Require a positive OpenCode
            -- capability advertisement so an upgraded server can never dispatch one of these
            -- rows to a pre-0.1.82 process during a rolling release: a session recorded on
            -- OpenCode, whatever key it spends, or one without an engine named opencode.
            AND (
              ${supportsOpenCode}
              OR COALESCE(s."engine", s.provider, 'claude') <> 'opencode'
            )
            -- The same gate for Antigravity (migration 0367): every runner shipped before one
            -- that advertises it reads the slug as Claude.
            AND (
              ${supportsAntigravity}
              OR COALESCE(s."engine", s.provider, 'claude') <> 'antigravity'
            )
            -- …and, for a session without an engine, a configured provider that borrows Antigravity
            -- (a Gemini key): the slug is the row's own, but the runner is handed an antigravity job
            -- all the same. The rows dispatch resolves, an enabled one the session's owner may use
            -- (providerSlugsOn); migration 0372's trigger still counts every shared row, which can
            -- only refuse a claim this statement never makes. A recorded engine answered above.
            AND (
              ${supportsAntigravity}
              OR s."engine" IS NOT NULL
              OR NOT EXISTS (
                SELECT 1 FROM "model_provider" mp
                WHERE mp."slug" = s.provider
                  AND mp."runtime" = 'antigravity'
                  AND NOT (s.provider = 'dsh' AND s."provider_builtin")
                  AND mp."enabled"
                  AND ${usableProviderSql('mp', Prisma.raw('s."owner_id"'))}
              )
            )
            -- A runner may only ever drive the sessions of its own account, and those of a team its person added it to
            -- (runners/added-runner.ts): the ones they asked for, or any member's once it is open.
            AND ${runnerTakesSessionSql(runnerId, 's')}
            -- The capacity caps below hold back new work. A drain-scoped claim (ClaimingRunner.onlySessionIds)
            -- starts none: it is for a session whose engine is already running a turn on this runner, and the
            -- runner holds the message it brings until its update. Refused here, its row would read PENDING
            -- while that engine runs, so it is exempt from all three; an unscoped claim never is.
            AND (${overflow}::boolean OR ${scopedClaim}::boolean OR (
              -- A slot is an active turn, not a warm process. Idle AWAITING_INPUT and
              -- legacy INTERRUPTED sessions remain resumable without consuming capacity.
              -- Plus the slots other sessions' background jobs hold, which the runner admits a turn
              -- against (runnerBackgroundHeldSessions): counted by turns alone, a runner whose jobs and
              -- turns fill it was handed a claim it could not start, and the row read RUNNING, "Getting
              -- the session ready", until a turn ended, instead of queued behind a full runner.
              ${runnerActiveTurns(runnerId)} + ${runnerBackgroundHeldSessions(runnerId, Prisma.sql`s.id`)} + ${runnerSubagentSlots(runnerId)}
                < (SELECT r."max_concurrent" FROM "runner" r WHERE r.id = ${runnerId})
              -- Batch-run cap, independent of the runner cap above: a closed set the user
              -- dispatched together, with the cap they chose for it.
              AND (
                s."batch_id" IS NULL
                OR ${batchActiveTurns('s')} < s."batch_max_concurrent"
              )
              -- Spawn-tree cap, independent of both caps above. Where a batch run is closed and
              -- user-capped, a tree grows on its own and is capped by the server. See
              -- session-tree-sql.ts for why the ceiling is a share of the runner and why a
              -- supervisor is exempt from the count.
              AND (
                s."root_session_id" IS NULL
                OR ${treeActiveTurns('s')} < ${treeCeiling(runnerId)}
              )
            ))
            -- Run now (decisions D, F): a session whose queued message its owner passed is taken past the three caps
            -- above, with no ceiling over the runner's limit. Only for a runner whose process declares it admits such a
            -- turn: an older one would refuse it past its own max, or evict nothing and run it anyway.
            AND (NOT ${overflow}::boolean OR (
              NOT ${scopedClaim}::boolean
              AND ${overCapacityPassPendingSql('s')}
              AND EXISTS (
                SELECT 1 FROM "runner" r WHERE r.id = ${runnerId}
                  AND ${OVER_CAPACITY_V1} = ANY(r.capabilities)
              )
            ))
            -- A message may be queued behind a merge/commit still executing on this
            -- session's checkout (createTurn enqueues it PENDING rather than rejecting).
            -- Don't hand it a slot until that git operation settles off 'pending', or the
            -- turn would run concurrently with the mutation. Mirrors, in SQL, the staleness
            -- bound of pendingWorktreeOperationMayBeExecuting: a dead owner past the margin
            -- stops fencing so a crashed operation can't wedge the turn forever (a live
            -- runner also fails it via failAbandonedWorktreeOperations). Shared with the
            -- session list, which names this gate to the user, so the two cannot drift.
            AND NOT ${worktreeOperationFenceSql('s')}
            -- A GitHub workspace's sessions wait for its clone (docs/github-workspace-design.md §6): until the runner
            -- reports it READY the work dir is not there, and an engine started in it would fail. Shared with the
            -- session list, which names this gate (WORKSPACE_CLONING / WORKSPACE_CLONE_FAILED) to the person waiting.
            AND NOT ${workspaceCloneHoldSql(Prisma.sql`s`)}
            -- Keep Free (runner-disk-gate.ts): a session that has never run waits while its workspace's disk is below the
            -- runner's floor; one that has run takes its next message. Shared with the session list (disk_below_floor).
            AND NOT ${sessionDiskHoldSql('s')}
            -- Disk pressure (runner-disk-pressure-gate.ts): hold new, never-run sessions while the busy runner's
            -- disk is saturated (full avg60 above threshold), releasing on recovery or at 15 minutes.
            AND NOT ${sessionDiskPressureHoldSql('s')}
          -- A person first: a session whose queued work is a person's message, or a person's new conversation, takes
          -- the next free slot before a task's, a schedule's or another session's (personWaitingSql). Someone is
          -- watching it; the background work behind it is not.
          --
          -- Then the members of a team take turns (docs/team-design.md §6.1), so one member's forty tasks do not hold
          -- every slot until they end: whoever has the fewest turns running here, and between two with as many, whoever
          -- a turn was started for longest ago. One requester's own work keeps the order below.
          --
          -- Then fair-queue across spawn trees, then oldest first. A hard sub-cap can only make a
          -- runner idle while work waits; ordering gives the same protection without that —
          -- the tree already holding the most active turns is picked last, so one tree may use
          -- the whole machine while nothing else wants it and yields the next slot the moment
          -- something does. A session in no tree counts 0 and therefore sorts ahead of every
          -- contended tree, which is what keeps ordinary work from queueing behind orchestration.
          --
          -- This only decides who takes the NEXT free slot; it cannot reclaim one already held,
          -- and turns are long, so convergence is slow by construction. Preemption is the thing
          -- that would fix that, and is deliberately not attempted here.
          ORDER BY ${personWaitingSql('s')} DESC,
            COALESCE(requester_load.active_turns, 0) ASC,
            requester_load.claimed_at ASC NULLS FIRST,
            COALESCE(tree_load.active_turns, 0) ASC,
            s."created_at" ASC
          FOR UPDATE OF s NOWAIT
          LIMIT 1
        )
        RETURNING id, engine, provider, provider_builtin AS "providerBuiltin", owner_id::text AS "ownerId"
      `);
        // The ordinary claim first, so a message already waiting takes a slot that came free before a passed one is
        // put over the limit (F). The overflow claim runs only when it took nothing and a pass waits in this runner's
        // queued rows (session_runner_turn_state_idx).
        let claimed = await claimOne(false);
        if (claimed.length === 0 && !scopedClaim) {
          const [waiting] = await tx.$queryRaw<Array<{ waiting: boolean }>>`
            SELECT EXISTS (
              SELECT 1 FROM "session" s
               WHERE s."assigned_runner_id" = ${runner.id}::uuid
                 AND s."over_capacity_turn_id" IS NOT NULL
                 AND ${sessionHeldSql('s')} AND s."turn_state" = 'QUEUED'
            ) AS waiting`;
          if (waiting?.waiting === true) claimed = await claimOne(true);
        }
        // A row an older replica wrote has no engine: record the one it is about to run on, derived by
        // the rules that replica follows, in this same transaction (§1.1). From here on nothing derives
        // it again — a later edit of its key cannot move it onto another CLI.
        const row = claimed[0];
        if (row && row.engine == null) {
          const derived = await legacySessionEngine(tx, row);
          if (derived) {
            await tx.$executeRaw`UPDATE "session" SET "engine" = ${derived} WHERE "id" = ${row.id}::uuid AND "engine" IS NULL`;
          }
        }
        return claimed;
      }, loggedRetry(this.logger, 'queue.trySessionClaim', {
        // It queues behind a busy pool rather than failing into the runner's immediate retry — see
        // RUNNER_POLL_TRANSACTION_MAX_WAIT_MS in runner-api.controller.ts.
        transaction: { maxWait: RUNNER_POLL_TRANSACTION_MAX_WAIT_MS },
      }));
      if (rows.length === 0) return null;
      // The PENDING -> RUNNING commit changes the task row's queued/running overlays. Announce it
      // before hydration: buildSession can fail after the claim committed, and in that case there
      // is still a durable state change every connected client must reconcile.
      this.realtime.publishSessionUpdated(rows[0].id);
      try {
        return await this.buildSession(rows[0].id, runner.residentEngines?.includes(rows[0].id) ?? false);
      } catch (error: any) {
        const refusal = error?.getResponse?.();
        const held = refusal?.code === 'POOL_ACCOUNT_PAUSED'
          ? `Account paused until ${refusal.pausedUntil}`
          : credentialHoldMessage(refusal);
        if (!held) throw error;
        // A credential that stopped being one the session can run on between the hold above and
        // this build — a key edited in that window — puts it back to wait, as a pause does.
        await this.prisma.session.updateMany({
          where: { id: rows[0].id, ...turnStateFilter(['IN_FLIGHT']) },
          data: {
            turnState: 'QUEUED',
            error: held,
          },
        });
        this.realtime.publishSessionUpdated(rows[0].id);
        return null;
      }
    } catch (err: any) {
      // pg error 55P03 = lock_not_available: FOR UPDATE NOWAIT cannot lock the
      // candidate row because a concurrent transaction (e.g. activateLeases in a
      // reclaim storm) holds it. Say so, so the outer claimSessionForRunner loop
      // retries instead of starving forever.
      if (
        err?.code === '55P03' ||
        err?.meta?.code === '55P03' ||
        String(err?.message ?? '').includes('55P03') ||
        String(err?.message ?? '').includes('lock_not_available')
      ) {
        return LOST_LOCK;
      }
      throw err;
    }
  }

  /**
   * The Codex and Claude accounts a claim builds `session`'s engine on: its own, else its workspace's.
   *
   * On Automatic — nobody pinned it, and its workspace leaves the account to Orbit — one its runner's
   * own snapshot already reports spent is left first, for one with room (accountBeforeDispatch), when
   * the runner can carry the conversation there. Before, the engine was built on it anyway, its first
   * turn failed on the usage limit, and only then did the turn-complete or events path make this same
   * move and the retry sweep send the message again: a failed start and up to a sweep's wait, for a
   * reset time the snapshot had already stated.
   *
   * The move is a compare-and-set on the account the claim read, so a pick made in between wins; it owes
   * the transcript its line (the one a failure's move says), which the engine this claim starts carries
   * on its first event.
   *
   * A session on a Default its owner removed from Orbit is moved too, to the account Automatic picks among
   * those that remain, on any runner and pinned or not, and is unpinned there: nothing runs on that Default
   * any more. A runner that cannot carry the conversation rebuilds it there as it can, or says why not.
   */
  private async accountsForClaim(session: {
    id: string;
    ownerId: string;
    assignedRunnerId: string | null;
    provider: string | null;
    providerBuiltin: boolean;
    model?: string | null;
    codexAccount: string | null;
    codexAccountPinned: boolean;
    claudeAccount: string | null;
    claudeAccountPinned: boolean;
    antigravityAccount: string | null;
    antigravityAccountPinned: boolean;
    kimiAccount: string | null;
    kimiAccountPinned: boolean;
    cursorAccount: string | null;
    cursorAccountPinned: boolean;
    env: unknown;
    workspace: WorkspaceAccountChoices | null;
    assignedRunner: (AccountRunner & {
      accountNames: unknown; capabilities: string[]; runtimeDefaultModels: unknown; modelCatalog: unknown;
    }) | null;
  }, workspaceEnv: Record<string, string> | null): Promise<WorkspaceAccountChoices> {
    const workspace = session.workspace;
    const accounts: WorkspaceAccountChoices = {
      codexAccount: session.codexAccount ?? workspace?.codexAccount,
      claudeAccount: session.claudeAccount ?? workspace?.claudeAccount,
      antigravityAccount: session.antigravityAccount ?? workspace?.antigravityAccount,
      kimiAccount: session.kimiAccount ?? workspace?.kimiAccount,
      cursorAccount: session.cursorAccount ?? workspace?.cursorAccount,
    };
    const engine = isAccountEngine(session.provider) ? session.provider : null;
    const runner = session.assignedRunner;
    if (!engine || !isBuiltinProvider(session.provider, session.providerBuiltin) || !runner) return accounts;
    const column = ACCOUNT_CHOICE[engine];
    const own = session[column];
    const now = new Date();
    const move = await countedAccountBeforeDispatch(
      this.prisma,
      session.assignedRunnerId!,
      engine,
      { account: own, pinned: session[ACCOUNT_PINNED[engine]] },
      // The account a directory variable names is read off the env the engine starts on (engineBaseEnv).
      workspace && { ...workspace, env: engineBaseEnv(workspaceEnv, session.env) },
      // An account that account health takes out is left as a paused one is (§7.6), unless this run is its trial.
      await withAccountHealth(this.prisma, session.ownerId, session.assignedRunnerId, runner, now, session.id),
      now,
      runModelOn(engine, session.model, runner),
    );
    if (!move || (!move.defaultRemoved && !(runner.capabilities ?? []).includes(ACCOUNT_MOVE_CAPABILITY[engine]))) {
      return accounts;
    }
    const pinned = ACCOUNT_PINNED[engine];
    const { count } = await this.prisma.session.updateMany({
      where: { id: session.id, [column]: own, ...(move.defaultRemoved ? {} : { [pinned]: false }) },
      data: { [column]: move.to, ...(move.defaultRemoved ? { [pinned]: false } : {}) },
    });
    if (count === 0) return accounts;
    // Owed only when no other line is: one already owed (a pool's) is said first, as PoolNotices.owe keeps it.
    const notice = accountSwitchNotice(engine, move, runner);
    if (notice) await this.prisma.session.updateMany({ where: { id: session.id, poolSwitchNotice: null }, data: { poolSwitchNotice: notice } });
    // A resident engine still holds the previous account's environment. Reload before
    // the next message so a pause cannot be bypassed by reusing that warm process, nor a removed Default,
    // nor an account health took out, which would only refuse it again.
    if (move.paused || move.defaultRemoved || move.blocked) await new PoolNotices(this.prisma, this.realtime).carrier(session.id, engine);
    return { ...accounts, [column]: move.to };
  }

  private async buildSession(sessionId: string, engineResident = false): Promise<ClaimedSession> {
    const session = await this.prisma.session.findUniqueOrThrow({
      where: { id: sessionId },
      include: {
        // The workspace's standing "always allow" grants ride along: they are what turns an
        // approval a human already answered into one this session never has to ask again.
        workspace: { include: { permissionRules: { orderBy: { createdAt: 'asc' } } } },
        workspaceMachine: { select: claimMachineSelect },
        // A scheduled task's run: its level decides the tools it may and may not call (§6.2, schedule-access.ts).
        scheduleRun: { select: { accessLevel: true, trigger: true, schedule: { select: { accessLevel: true } } } },
        task: {
          select: {
            codeless: true,
            // The claim that starts a run's first turn carries its acceptance command (acceptancePreflightClaimFields).
            acceptanceCommand: true,
            acceptanceExpectedExitCode: true,
            project: {
              select: {
                codebases: {
                  where: LIVE_BINDING_WHERE,
                  select: { integrationRef: true },
                  take: 1,
                },
              },
            },
          },
        },
        // `engines` carries the Codex and Claude accounts this runner has, which is where the chosen
        // account resolves to a CODEX_HOME or a CLAUDE_CONFIG_DIR.
        assignedRunner: {
          select: {
            runtimeDefaultModels: true,
            modelCatalog: true,
            runsAsRoot: true,
            engines: true,
            // What naming the account it moves to reads (accountSwitchNotice).
            accountNames: true,
            accountPauses: true,
            // A Default its owner removed from Orbit, which the claim moves a session off (accountsForClaim)
            // and dispatch never runs one on (resolveProviderExec).
            defaultRemoved: true,
            // What moving it off a spent account before this start reads (accountsForClaim).
            planUsage: true,
            capabilities: true,
            ...RUNNER_LOGINS,
            // Whose Cloud Machine it is, whose browser is theirs alone (browserClaimFields).
            managedRunner: { select: WHOSE_MACHINE },
          },
        },
        // The account-level permission default and orchestration switch, which replaced the
        // per-workspace ones.
        ...WORK_PREFERENCES,
      },
    });
    // Resume only when the runtime actually established its conversation — i.e. the
    // session has at least one completed turn (numTurns > 0). A first spawn that
    // died before the runtime ever ran (bad PATH, missing cwd, …) still leaves a seeded
    // turn behind, so "has any turn" would wrongly resume a session that
    // was never created, failing forever with "No conversation found".
    // Serialize lazy first-turn seeding with createTurn. A message can arrive after the
    // PENDING->RUNNING claim but before buildSession runs; without the Session row lock it
    // could take seq=1 and make this path mistake the follow-up for the opening prompt.
    // Retried whole. The session row an aborted attempt inserted does not exist, so a re-run
    // inserts one session rather than a second — and the capacity fence it commits under is
    // re-evaluated inside the closure on every attempt.
    //
    // An import session has no prompt to seed (it resumes a conversation that already exists in
    // its transcript), and must not gain one: the runner replays the transcript as events inside
    // its first claim, and a seeded turn would hand the engine an empty "user message" instead.
    // Keyed on the durable provenance and not on importSourceCwd, which /import-result clears as
    // soon as the replay lands: the claim that carried the import is not the only one that has to
    // skip this. The claim a first message arrives on is the same session with the same absent
    // prompt, and a seed there would put an empty turn ahead of the person's own — at seq 1,
    // which the message has already taken.
    //
    // And a seed needs a prompt to lay down: the opening turn IS the session's prompt, so a session
    // with none has nothing to put there. `importSession` is the only creator that writes an empty
    // prompt and leaves the seed to this — `create` writes one only for a session opened with
    // attachments alone, and seeds that turn itself — so for a transcript imported before `importedAt`
    // existed to say so durably, that empty prompt is all that is left of what the row is, and
    // reading it here is what reaches those rows. Without that, the claim a first message arrives
    // on seeds a turn behind the person's own: a runner slot spent spawning an engine to read an
    // empty message, and — before the seq below stopped being a constant — a claim that died on
    // @@unique([sessionId, seq]) for the seq the message had already taken, after committing the
    // session to RUNNING.
    //
    // And a wiki chat or a Drive chat lays no turn down here: its opening turn was filed with the session, under
    // the owner's own UUID (SessionsService.writeChat), so its words are first-hand. A seed under
    // `initial-` would hand the engine the same message twice.
    if (!session.importedAt && session.prompt !== '' && !chatFiledItsOpening(session)) {
      await withTransactionRetry(this.prisma, async (tx) => {
        await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${session.id}::uuid FOR UPDATE`;
        const seedClientTurnId = `initial-${session.id}`;
        const existingSeed = await tx.conversationTurn.findUnique({
          where: {
            sessionId_clientTurnId: {
              sessionId: session.id,
              clientTurnId: seedClientTurnId,
            },
          },
          select: { id: true },
        });
        if (existingSeed) return;
        // Allocated from the table, never assumed to be 1. This was the only producer of a
        // conversation turn that hardcoded a seq; every other one reads max(seq)+1 for the same
        // reason — sessions.insertTurnLocked, the reaper's `end` turn, and the runner's acceptance
        // shell turn — and the message a first claim arrives on has already taken seq 1 by the time
        // this runs.
        const last = await tx.conversationTurn.findFirst({
          where: { sessionId: session.id },
          orderBy: { seq: 'desc' },
          select: { seq: true },
        });
        const turn = await tx.conversationTurn.create({
          data: {
            // The id the active view listed the opening under while no runner had it (`openingTurnId`).
            id: openingTurnId(session.id),
            sessionId: session.id,
            seq: (last?.seq ?? 0) + 1,
            clientTurnId: seedClientTurnId,
            kind: 'message',
            content: session.prompt,
            status: 'PENDING',
            ...openingSenderOf(session),
          },
          select: { id: true },
        });
        await tx.attachment.updateMany({
          where: { sessionId: session.id, turnId: null },
          data: { turnId: turn.id },
        });
      }, loggedRetry(this.logger, 'queue.buildSession'));
    }
    // Continue the monotonic event seq past whatever a prior run persisted (incl. a
    // failed first run's error events) so new events never collide; 0 when fresh.
    //
    // Raw SQL, never `runEvent.aggregate`. Prisma compiles an aggregate to
    // `SELECT MAX("seq") FROM (SELECT "seq" … WHERE session_id = $1 OFFSET $2) AS "sub"`, and
    // that OFFSET — a bind parameter, always 0 — stops the planner flattening the subquery, so
    // MAX cannot be pushed down: it scans every event this session has, one heap visit each
    // (measured: 5125 heap blocks and 5172 buffers for a 5125-event session, against the 4
    // buffers and single index tuple `max(seq)` reads). A claim on a busy session then pays a
    // cold-cache scan of thousands of scattered pages, which saturates the disk for every
    // other query. Same shape as project-fuse.service.ts / task-checkpoint.service.ts.
    const [maxSeqRow] = await this.prisma.$queryRaw<Array<{ max: number }>>`
      SELECT coalesce(max("seq"), 0) AS "max" FROM "run_event" WHERE "session_id" = ${session.id}::uuid
    `;
    const maxSeq = Number(maxSeqRow?.max ?? 0);
    const { workspace, workspaceMachine } = session;
    const workspaceEnv = workspaceMachineEnv(workspace?.env, workspaceMachine?.env);
    const taskIntegrationRef = session.task && !session.task.codeless
      ? session.task.project?.codebases[0]?.integrationRef
      : null;
    // Its runner, with the logins its requester may use there (runner-logins.ts).
    const runner = session.assignedRunner && loginsFor(session.assignedRunner, session);
    // The account this start builds the engine on — moved first off one the runner's own snapshot
    // already reports spent, on Automatic, rather than after the engine's first turn fails there.
    const accounts = await this.accountsForClaim({ ...session, assignedRunner: runner }, workspaceEnv);
    const declared = session.provider ?? null;
    // The engine it runs on is its own (the claim recorded one for a row that had none), never one
    // read off its credential: the credential is resolved below only for where that engine sends its
    // requests. A session nobody can place — its key gone before it ever recorded an engine — is
    // refused as a slug nothing holds always was.
    const engine = recordedEngine(session.engine) ?? (await legacySessionEngine(this.prisma, session));
    if (!engine) throw new BadRequestException(`provider not available: "${declared}"`);
    // A configured (custom) provider borrows a built-in runtime: resolve the runner-facing
    // built-in provider, model, and process env (baseUrl + decrypted key injected)
    // here, so the runner receives a plain claude/codex job and needs no changes. Ownership
    // scope: a personal (BYOK) provider resolves only for its owner's sessions — otherwise a
    // user could burn another tenant's key by naming their slug — and a shared one only for an
    // admin's (usableProviderScope). A slug no provider holds may be one
    // of the owner's account pools, which dispatches as the member chosen for this claim — or, for a Codex
    // pool of their own, through the pool gateway on the ChatGPT login it holds — or a shared pool the
    // owner is in, which dispatches through the pool gateway; each on a token minted for this claim.
    let declaredSlug = declared;
    let declaredIsBuiltin = isBuiltinProvider(declared, session.providerBuiltin);
    let effectiveProviderBuiltin = session.providerBuiltin;
    // The key the slug names, or a retired name of one; and for a legacy built-in dsh session whose
    // workspace holds no key of its own, the owner's default DeepSeek key (docs/provider-engine-contract.md
    // §4.1) — a built-in credential is otherwise no key.
    let configuredRow = await dispatchKeyRow(
      this.prisma,
      { ownerId: session.ownerId, provider: declared, providerBuiltin: session.providerBuiltin },
      workspaceEnv,
    );
    // On the Team Cloud Machine, a built-in session that has nothing else to run on (noLoginHere refuses it)
    // resolves onto the team's key or pool for its engine once one is added, and persists that provider on the row.
    // Sessions that already carry their own credential (workspace/session env key, OpenCode free model, or an
    // explicit `orbit-<key>/<model>` OpenCode model) stay on what they asked for.
    const runEnv = engineBaseEnv(workspaceEnv, session.env);
    let boundTeamSlug: string | null = null;
    if (
      session.assignedRunner?.managedRunner?.teamShared &&
      declaredIsBuiltin &&
      !configuredRow &&
      noLoginHere(engine, runner, { env: runEnv, model: session.model })
    ) {
      const teamCred = await teamCloudCredentialForEngine(
        this.prisma, session.ownerId, engine, session.model, spenderOf(session),
      );
      if (teamCred?.kind === 'key') {
        configuredRow = teamCred.row;
        declaredSlug = teamCred.slug;
        declaredIsBuiltin = false;
        effectiveProviderBuiltin = false;
        boundTeamSlug = teamCred.slug;
      } else if (teamCred?.kind === 'pool') {
        declaredSlug = teamCred.slug;
        declaredIsBuiltin = false;
        effectiveProviderBuiltin = false;
        boundTeamSlug = teamCred.slug;
      }
    }
    // Claude Code on an OpenAI key runs on a token minted for this claim, never the key (key-gateway.ts).
    const keyRow = await withKeyGatewayToken(this.prisma, session, engine, configuredRow);
    const poolModelContext = {
      runtimeDefaultModels: session.assignedRunner?.runtimeDefaultModels,
      modelCatalog: session.assignedRunner?.modelCatalog,
    };
    const customRow = declaredIsBuiltin
      ? keyRow
      : (keyRow ??
        (await this.resolveLoginPool(this.prisma, session, declaredSlug!, true, engine, poolModelContext)) ??
        (await this.resolvePoolMember(this.prisma, session, declaredSlug!, true)) ??
        (await this.resolveSharedPool(this.prisma, session, declaredSlug!, true, poolModelContext)));
    if (boundTeamSlug && customRow) {
      await this.bindTeamCloudProvider(session.id, declared, boundTeamSlug);
    }
    // A Claude pool of the owner's own that none of its members can run still dispatches, on the Claude
    // default: the line resolvePoolMember just owed the transcript says so. Any other slug nothing holds
    // is refused by resolveProviderExec. A Codex pool always resolves to its gateway above, never to the
    // runner's own login.
    const poolFallback = !declaredIsBuiltin && !customRow
      && (await accountPoolRuntime(this.prisma, session.ownerId, declaredSlug!)) === AgentProvider.CLAUDE;
    // An OpenCode model may name one of the owner's configured keys, which the exec writes in.
    const openCodeKeys = declaredSlug === AgentProvider.OPENCODE ? await openCodeKeyRows(this.prisma, session.ownerId) : undefined;
    const resolveExec = (sessionModel: string | null) =>
      resolveProviderExec({
        engine,
        declaredProvider: poolFallback ? AgentProvider.CLAUDE : declaredSlug,
        declaredProviderBuiltin: poolFallback || effectiveProviderBuiltin,
        customRow,
        openCodeKeys,
        sessionModel,
        usesRuntimeDefaultModel: session.usesRuntimeDefaultModel,
        runtimeDefaultModels: session.assignedRunner?.runtimeDefaultModels,
        workspaceModel: workspace?.model,
        modelCatalog: session.assignedRunner?.modelCatalog,
        workspaceEnv,
        // The session's own env (Settings panel), laid over the workspace's.
        sessionEnv: session.env,
        // The account picked for this session, else its workspace's (accountsForClaim).
        codexAccount: accounts.codexAccount,
        claudeAccount: accounts.claudeAccount,
        antigravityAccount: accounts.antigravityAccount,
        kimiAccount: accounts.kimiAccount,
        cursorAccount: accounts.cursorAccount,
        runner,
      });
    let exec = resolveExec(session.model);
    // The value the resolution ran on, for the claim-model line below: moved to the PATCH winner's
    // when that compare-and-set loses, so the line shows the choice dispatch actually used.
    let resolvedFrom = session.model;
    // Snapshot an inherited default on the session at its first claim, and refresh one the runtime
    // has since retired. Later Runtime heartbeat changes must not silently switch an
    // already-established conversation on reclaim/resume — only a model that is no longer offered
    // at all moves, and then the row must stop naming it or the pickers would keep showing a dead
    // id the session isn't running.
    if (session.model === null || session.model.trim() === '' || exec.retiredPin) {
      // A user may PATCH an explicit session model after this snapshot was read. Compare against
      // the exact value that resolution ran on, so materialization is a compare-and-set instead of
      // overwriting that concurrent choice.
      const materialized = await this.prisma.$executeRaw`
        UPDATE "session"
        SET "model" = ${exec.model}
        WHERE "id" = ${session.id}::uuid
          AND "model" IS NOT DISTINCT FROM ${session.model}
      `;
      if (materialized === 0) {
        // A concurrent Session config PATCH won the CAS. Dispatch must use that explicit choice,
        // not the stale Runtime/legacy default resolved from the pre-PATCH snapshot. Re-resolving
        // also retains the built-in cross-provider safety coercion.
        const winner = await this.prisma.session.findUniqueOrThrow({
          where: { id: session.id },
          select: { model: true },
        });
        exec = resolveExec(winner.model);
        resolvedFrom = winner.model;
      }
    }
    const provider = exec.provider;
    // The engine this claim starts is handed the session's env as it stands now (exec.env): the
    // Settings panel owes no restart for it (sessionSettingsOf). Only while the env is still the one
    // read: a PATCH landing since then is not in this engine, and stays owed.
    await this.prisma.session.updateMany({
      where: { id: session.id, envChangedAt: session.envChangedAt },
      data: { envAppliedAt: new Date() },
    });
    // What the runner is handed as the model: the session's own id, except an OpenCode session on a
    // key, which names it the way OpenCode selects it (resolveProviderExec `runnerModel`).
    const runnerModel = exec.runnerModel ?? exec.model;
    // What this claim decided about the model, `claim-model {json}` (claim-model-log.ts): the
    // catalogue the assigned runner reported, what the resolver was offered, and what the runner is
    // told to run. Diagnostic for the Antigravity Google-account rollout, whose failure mode was a
    // catalogue id reaching the runner as no `--model` at all with nothing on this side to read.
    this.logger.log(
      claimModelLogLine({
        sessionId: session.id,
        provider,
        requestedModel: resolvedFrom,
        catalog: (session.assignedRunner?.modelCatalog as RunnerModelCatalog | null)?.[provider],
        offered: runtimeCatalogModels(session.assignedRunner?.modelCatalog, provider),
        resolvedModel: runnerModel,
      }),
    );
    const permissionMode = resolvePermissionMode(session.permissionMode, preferencesHolderOf(session));
    // Claude spawns with a pre-generated --session-id, so a Claude row without one has no
    // conversation the runtime could resume — it was created before the column existed, or
    // its id was minted by a different runtime. Generate a fresh UUID, persist it, reset
    // numTurns so the runner does a first spawn instead of --resume (which would fail —
    // Claude has no session file for the new id), and force resume=false so the runner
    // doesn't try to pick up a non-existent conversation.
    // An imported session's conversation is already on disk — the runner placed the transcript
    // as its first claim's work — so the spawn must resume it, and none of this session's claims
    // has settled a turn (an import settles none, and its own claim spawns no engine). The
    // durable provenance says so where numTurns=1 used to stand in for it: read there, that fake
    // turn was indistinguishable from a real one everywhere else numTurns is consulted.
    // Seeded from Orbit's record, Claude has no conversation of its own yet either, but one to resume: the runner
    // rebuilds it natively from that record before --resume (runner transcript_rebuild.go).
    const seeded = provider === AgentProvider.CLAUDE && session.seedFromRecord != null;
    let resume = session.numTurns > 0 || session.importedAt != null || seeded;
    if (provider === AgentProvider.CLAUDE && !session.runtimeSessionId) {
      const id = randomUUID();
      await this.prisma.session.update({
        where: { id: session.id },
        data: { runtimeSessionId: id, ...(seeded ? {} : { numTurns: 0 }) },
      });
      session.runtimeSessionId = id;
      if (!seeded) {
        session.numTurns = 0;
        resume = false;
      }
    } else if (provider === AgentProvider.CLAUDE && !resume && session.runtimeSessionId) {
      // numTurns alone understates what Claude has already opened: it only advances when a
      // turn settles through turn-complete, and a turn still in flight when the session ends
      // is drained to ANSWERED without it (finalizeRun). A session ended mid-turn therefore
      // keeps numTurns at 0 over a conversation that exists — and a first spawn on an id
      // Claude has already used is refused outright ("Session ID ... is already in use"),
      // failing that run and every message sent after it. The runtime stamps the id it opened
      // on its own events, which is the evidence --resume is the right flag here.
      resume = await this.claudeConversationOpened(session.id, session.runtimeSessionId);
    }
    const runtimeSessionId = session.runtimeSessionId ?? undefined;
    const sessionUuid = runtimeSessionId ?? session.id;
    // §6.3 step 1: hand the runner the frozen SOURCE snapshot. `undefined` for a Legacy session —
    // and that absence is the compatibility guarantee, not an omission: it is exactly the payload
    // every runner has always received, so nothing about their behaviour changes (SR46).
    // A commit only one machine has (a fork's snapshot, an unlanded verification subject) has that machine as its authority.
    const source = sessionSourceSnapshot(
      session,
      (await localAuthorityBindings(this.prisma, [session])).get(session.id)
        ?? await this.sourceBinding(session.sourceCodebaseId),
    );
    // The mode as asked, but for the substitutions that are not predictions: a scheduled run on Claude Code runs in
    // Auto (one its schedule's condition started in Default), and Bypass reaching a root runner (a session that would exit during startup) runs as Auto. A Claude model
    // whose catalogue row lists no Auto is handed Auto all the same: its engine says what it settles on, and the runner
    // corrects it when it settles lower (claim-permission-mode.ts). Each substitution is logged and recorded.
    const claimedMode = claimPermissionMode(provider, permissionMode, runAccessLevel(session.scheduleRun), session.assignedRunner?.runsAsRoot, runTrigger(session.scheduleRun));
    const handedPermissionMode = claimedMode.mode;
    if (claimedMode.substitution) {
      this.logger.log(claimPermissionModeLogLine({
        sessionId: session.id,
        provider,
        model: runnerModel,
        mode: handedPermissionMode,
        substitution: claimedMode.substitution,
      }));
    }
    // The mode this claim hands the runner is the session's actual mode until its engine says otherwise
    // (actual-permission-mode.ts): for an engine that reports none, it is the whole answer. A Claude engine the runner
    // still runs takes the turn as it is, and what it reported stands.
    if (claimRecordsMode(provider, engineResident)) {
      await recordActualPermissionMode(this.prisma, session.id, handedPermissionMode, 'CLAIM', null, claimedMode.substitution);
    }
    return {
      sessionId: session.id,
      provider,
      runtimeSessionId,
      // A session moved by handoff whose new conversation has not taken it yet (migration 2377): the runner starts the
      // engine's new-session path and seeds it from Orbit's record (runner session_handoff.go). Only when set, so every
      // other claim keeps the shape it had.
      ...(session.seedFromRecord != null ? { seedFromRecord: sessionHandoffSeedOf(session.seedFromRecord) } : {}),
      leaseOwner: session.inboxLeaseOwner ?? undefined,
      title: session.title,
      prompt: session.prompt,
      // The project directory the runtime runs in comes from the machine stamped by the claim.
      workDir: workspaceMachine?.workDir || undefined,
      // An Ask (migration 0850): the runner starts it read-only in a scratch folder of help articles, never in a
      // workDir (help/help-ask.ts). Only when set, so every other claim keeps the shape it had.
      ...(session.helpAsk != null ? { helpAsk: helpAskMarkerOf(session.helpAsk) ?? { page: null } } : {}),
      // Run now: this claim took the session over the runner's limit, for the turn named (only an overflow claim
      // keeps the pass). The runner admits it up to max + burst. Only when set, so every other claim keeps its shape.
      ...(session.overCapacityTurnId != null && turnStateOf(session) === 'IN_FLIGHT'
        ? { overCapacity: true, overCapacityTurnId: session.overCapacityTurnId }
        : {}),
      // Per-session worktree branch (generated at creation); the runner isolates the
      // session in a `git worktree` on this branch when workDir is a git repo.
      branch: session.branch ?? undefined,
      ...(session.moveSyncRef ? { moveSyncRef: session.moveSyncRef, moveSyncSha: session.moveSyncSha! } : {}),
      // The folder below workDir a no-worktree session runs in (POST /sessions `workSubdir`); the runner refuses
      // one that is missing or leaves workDir. Only when set, so every other claim keeps the shape it had.
      ...(session.workSubdir ? { workSubdir: session.workSubdir } : {}),
      // A codeless task's run with no branch yet (design §3, B2): a detached checkout, and the branch to
      // make only if the run changes something — or, for a runner too old for that, the branch up front.
      ...codelessClaimFields(session, workspace, session.assignedRunner?.capabilities),
      // Machine opt-in: auto-`git init` a non-git workDir so it can be isolated.
      autoInitGit: workspaceMachine?.autoInitGit ?? undefined,
      // A workspace made in a new folder under the runner's reposRoot (POST /sessions `newFolder`): the runner makes
      // workDir before the engine starts when it is missing (docs/first-workspace-contract.md §4). Only when true, so
      // every other claim keeps the shape it had.
      ...(workspaceMachine?.autoCreateWorkDir ? { createWorkDir: true } : {}),
      // The owner's Drive-chat workspace (docs/drive-chat-runs-on-cloud.md S7a-S7d): its workDir is the mounted drive,
      // which the runner never makes and loads no engine project config from. Only when set, as above.
      ...(isSystemWorkspace(workspace) ? { driveChat: true } : {}),
      // The branch this session merges into — its own recorded target, a code task's project
      // integration line, else the workspace's remembered default. Lets the runner judge
      // "already merged" against that branch instead of main.
      mergeTarget: session.mergeTarget
        ?? (taskIntegrationRef
          ? branchName(taskIntegrationRef)
          : workspace?.defaultMergeTarget ?? undefined),
      ...(workspace?.source === 'GITHUB' && session.branch && !source &&
        session.assignedRunner?.capabilities?.includes(WORKSPACE_FRESH_BASE_V1)
        ? { workspaceFreshBase: true } : {}),
      sessionUuid,
      maxSeq,
      // A Claude session moved here from another runner: a transcript this one still holds from an earlier stay is not
      // resumed. Only when true, so every other claim keeps the shape it had.
      ...(provider === AgentProvider.CLAUDE && resume && session.assignedRunnerId
        && (await sessionsLastRunElsewhere(this.prisma, [session.id], session.assignedRunnerId)).has(session.id)
        ? { ranElsewhere: true } : {}),
      resume,
      // Non-null = import PENDING: the runner performs the transcript import step inside this
      // claim (copy + event replay + /import-result) before spawning the engine.
      importSourceCwd: session.importSourceCwd ?? undefined,
      // …and this claim is the import and nothing else: /import-result parks the session at
      // AWAITING_INPUT (the only place that can — this claim carries no turn), so the runner
      // settles it and goes cold instead of warming an engine nothing has spoken to. Sent
      // separately from the marker above so a runner meeting an older control plane keeps
      // spawning: there /import-result does not park, and the engine is what keeps the session
      // reachable for the next message.
      importOnly: session.importSourceCwd != null,
      // Injected into the runtime process so the `orbit mcp` server knows its context.
      agentId: session.workspaceId ?? undefined,
      // §13.8: a conversation ABOUT a task needs the same tool context as one executing it — the
      // agent is asked to call `task_get` and `task_comment`, and both default to `ORBIT_TASK_ID`.
      // Only the tool default: `context_task_id` takes no execution claim, occupies no slot and is
      // invisible to the reaper, which is exactly why the two columns are separate.
      taskId: session.taskId ?? session.contextTaskId ?? undefined,
      // A task run's first turn: the runner looks up the programs its acceptance command calls before the engine
      // fetches the turn, and warns about missing ones (tasks/acceptance-preflight.ts). Never on a resume, and never
      // for a conversation about a task (`contextTaskId`), which runs no check.
      ...(session.taskId ? acceptancePreflightClaimFields(session.task, resume) : {}),
      // Mirror the owner's Session orchestration switch so the runner injects
      // ORBIT_ALLOW_ORCHESTRATION and `orbit mcp` exposes the session_* tools only while it is on.
      allowOrchestration: workspace != null && orchestrationEnabled(preferencesHolderOf(session)),
      // Absent while Watch is on for the owner, the payload runners have always had; `watchesDisabled` otherwise, so
      // the runner spawns the session without the watch tools (docs/watch-rollout.md).
      ...watchClaimFields(currentWatchRollout(), session.ownerId),
      // The same for the wiki (ORBIT_WIKI, wiki/wiki-rollout.ts): `wikiDisabled` when it is not on for the owner, so
      // the runner spawns the session without the wiki tools.
      ...wikiClaimFields(currentWikiRollout(), session.ownerId),
      // The Drive switch (drive/drive-switch.ts): `documentsDisabled` while it is off, so the runner spawns the
      // session without the drive tools.
      ...documentsClaimFields(),
      // The browser switch (managed-runner-browser-gate.ts): `browserEnabled` while it is on, so the runner spawns the
      // session with the browser tools; absent, they are not there.
      ...browserClaimFields(this.browserGate, session),
      // The sandbox switch (managed-runner-sandbox-gate.ts): `sandboxEnabled` while it is on, so the runner offers the
      // sandbox tools; absent, they are not there.
      ...sandboxClaimFields(this.sandboxGate),
      // The preview switch (managed-runner-preview-gate.ts): `previewEnabled` while it is on, so the runner offers the
      // preview tools; absent, they are not there.
      ...previewClaimFields(this.previewGate),
      // The hosted services switch (managed-runner-services-gate.ts): `servicesEnabled` while it is on, so the runner
      // offers the service tools; absent, they are not there.
      ...servicesClaimFields(this.servicesGate),
      // The owner's approvals of a checkout's own .agents/hooks.json on this runner (sessions/agy-hook-trust.ts), on
      // an Antigravity claim of an account that has any: the runner lets exactly those files through its guard.
      ...(await agyHookTrustClaimFields(this.prisma, session.ownerId, session.assignedRunnerId, provider)),
      // The Agent's Workflows switch (runner-api/workflow-run.ts): `workflowsDisabled` when its sessions may not start
      // a workflow, so the runner spawns the session without the `workflow` tool. Absent otherwise.
      ...workflowClaimFields(workspace),
      // Whose login the machine's own is (providers/runner-logins.ts): `noMachineLogin` where it is not the requester's.
      ...machineLoginClaimFields(runner),
      // A scheduled task's run (docs/scheduled-tasks-design.md §7.1): the runner spawns it with ORBIT_SCHEDULE_RUN=1,
      // which is what lists schedule_run_report in its `orbit mcp`. Absent for every other session.
      ...(session.scheduleRunId ? { scheduleRun: true } : {}),
      // Isolated Agent-First Landing sessions (§6.1, §6.4, §9.2): the runner injects ORBIT_SESSION_ROLE, strips
      // GitHub write credentials, enforces strict MCP allowlists, and runs post-turn CHECK_MUTATED_TREE.
      ...(session.openedBy === 'POLICY_GATE' || session.openedBy === 'LANDING_VERIFIER' ? { openedBy: session.openedBy } : {}),
      // Lets `orbit mcp` shrink its wait budget with depth, so a nested session_create(wait)
      // cannot outlast the one waiting on it.
      spawnDepth: session.spawnDepth,
      agent: {
        provider,
        // Resolved above: a per-session override, Runtime default/catalog value (coerced for
        // built-ins so the runner never execs `codex -m claude-*`), or ModelProvider default.
        model: runnerModel,
        appendSystemPrompt: workspace?.appendSystemPrompt ?? undefined,
        systemPrompt: workspace?.systemPrompt ?? undefined,
        // A scheduled run is held to the level it started with (runAccessLevel, design §6.2).
        allowedTools: scheduleRunAllowedTools(
          dispatchAllowedTools(provider, ALWAYS_ALLOWED_TOOLS, workspace?.permissionRules ?? []),
          runAccessLevel(session.scheduleRun),
          provider,
          workspace?.permissionRules ?? [],
          session.assignedRunner?.capabilities,
          runTrigger(session.scheduleRun),
        ),
        disallowedTools: scheduleRunDisallowedTools(
          (workspace?.disallowedTools as string[] | null) ?? [],
          runAccessLevel(session.scheduleRun),
          provider,
        ),
        // A CHECK_ONLY run's Plan runs Codex in its read-only sandbox (design §6.2); absent for every other session.
        ...scheduleRunAgentFields(runAccessLevel(session.scheduleRun), runTrigger(session.scheduleRun)),
        // Normalized above, where it is recorded as the session's actual mode.
        permissionMode: handedPermissionMode,
        // Whether the fast lane is actually on. Policed HERE rather than where it was picked,
        // for the same reason an OpenCode variant is: the constraint is about the model this
        // session dispatches with, which a create request that named none does not know. A
        // session carrying the flag onto a model with no fast lane runs without it — both engines
        // would drop the setting in silence anyway (Claude ignores the key, Codex omits a tier its
        // catalogue does not advertise), and the runner would have sent something that does
        // nothing. For Codex the catalogue is this runner's own report, the same row the picker
        // drew the pill from.
        fastMode:
          session.fastMode &&
          fastModeAvailable(provider, runnerModel, session.assignedRunner?.modelCatalog as RunnerModelCatalog | null),
        // The engine's guess at the person's next message after each turn — decided here, on the
        // endpoint this claim actually resolved (common/prompt-suggestions-switch.ts).
        promptSuggestions: claimPromptSuggestions({
          owner: preferencesHolderOf(session),
          provider,
          runSource: session.runSource,
          spawnDepth: session.spawnDepth,
          env: exec.env,
        }),
        // Per-session effort wins; otherwise use the workspace's effort setting.
        // An OpenCode variant is model-defined, so it is only checkable once the assigned
        // runner's catalog is known — an account default carried over from another runtime
        // would otherwise reach the CLI as an unsupported `--variant`. A configured model that
        // declares the levels it accepts is held to them the same way.
        effort: normalizeEffortForRuntimeModel(
          provider,
          session.effort ?? workspace?.effort,
          runnerModel,
          session.assignedRunner?.modelCatalog,
          exec.reasoningLevels,
        ),
        // Includes a custom provider's injected baseUrl/key (else just the workspace's env).
        env: exec.env,
      },
      source,
      // No `naming`: a session is titled only on the server's DeepSeek key (SessionsService.beautifySessionLater),
      // never by the engine running it on the session's own provider.
    };
  }

  /**
   * Persist the team key or pool slug that a built-in Team Cloud Machine session resolved onto at claim, so later
   * turns, reloads and reads see the team credential it runs on. One-row CAS predicated on still being built-in.
   */
  private async bindTeamCloudProvider(sessionId: string, previousProvider: string | null, slug: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, ...(previousProvider !== null ? { provider: previousProvider } : {}), providerBuiltin: true },
      data: { provider: slug, providerBuiltin: false },
    });
  }

  /** Manual pauses wait at dispatch, before a credential or runner default can be consumed. `personId` is the one
   *  whose spend a key's share cap counts (spenderOf): in a team, not the account. */
  async accountPoolPausedUntil(
    ownerId: string, slug: string, now: Date, db: Prisma.TransactionClient | PrismaService = this.prisma, personId = ownerId,
  ): Promise<Date | null> {
    // This caller has only a slug. A pre-existing dsh pool keeps that identity; a native dsh
    // selection simply finds no pool. Other built-ins remain unambiguous.
    if (slug !== AgentProvider.DSH && isBuiltinProvider(slug)) return null;
    const own = await this.accountPool(ownerId, slug, db);
    if (own && own.engine !== AgentProvider.CODEX) {
      const paused = own.candidates.filter((candidate) => candidate.pausedUntil && candidate.pausedUntil > now);
      if (!paused.length) return null;
      const selection = selectPoolMember(own.candidates, null, now);
      if (selection.kind === 'SELECTED') return null;
      return selection.kind === 'EXHAUSTED' && selection.resetsAt
        ? selection.resetsAt
        : new Date(Math.min(...paused.map((candidate) => candidate.pausedUntil!.getTime())));
    }
    const pool = own ?? await this.sharedPoolOf(db, ownerId, slug);
    if (!pool) return null;
    const keys = await sharedPoolKeyCandidates(db, pool.id, now);
    const pauses = [...pool.logins, ...keys].flatMap((row) => row.pausedUntil && row.pausedUntil > now ? [row.pausedUntil.getTime()] : []);
    if (!pauses.length || pool.logins.some((login) => loginCanRun(login, now)) || keys.some((key) => keyCanRun(key, personId, now))) return null;
    return earliest(loginPoolResumesAt(pool.logins, now), poolKeysResumeAt(keys, personId, now)) ?? new Date(Math.min(...pauses));
  }

  /**
   * Why `session` has no sign-in of its requester's to run on there, or null (runner-logins.ts noLoginHere). A session on a
   * built-in credential runs on its engine's own sign-in, and so does one on a Claude pool none of whose accounts can run
   * (buildSession's poolFallback).
   */
  async loginHold(
    session: {
      ownerId: string; provider: string | null; providerBuiltin: boolean; model: string | null; env: Prisma.JsonValue;
      workspace: { env: Prisma.JsonValue } | null; workspaceMachine: { env: Prisma.JsonValue } | null;
    },
    engine: string | null,
    runner: Pick<AccountRunner, 'noLoginFor'> | null,
    now: Date,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<string | null> {
    // Orbit models bring the gateway credential, even on machines that forbid local OpenCode setup.
    if (session.provider === ORBIT_MODELS_PROVIDER_SLUG && orbitModelsEnabled()) return null;
    const env = engineBaseEnv(workspaceMachineEnv(session.workspace?.env, session.workspaceMachine?.env), session.env);
    const refusal = noLoginHere(engine, runner, { env, model: session.model });
    if (!refusal || !session.provider || isBuiltinProvider(session.provider, session.providerBuiltin)) return refusal;
    const pool = engine === AgentProvider.CLAUDE ? await this.accountPool(session.ownerId, session.provider, db) : null;
    if (!pool || pool.engine === AgentProvider.CODEX || choosePoolMember(pool.candidates, null, now)) return null;
    return pool.candidates.some(({ pausedUntil }) => pausedUntil && pausedUntil > now) ? null : refusal;
  }

  /** The selected member may have been paused after the claim; inbox requeues before the next turn. */
  async pausedPoolMemberUntil(
    ownerId: string,
    slug: string,
    session: { providerBuiltin?: boolean; poolMemberProviderId: string | null; poolCodexAccountId: string | null; poolKeyId: string | null },
    now: Date,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<Date | null> {
    if (isBuiltinProvider(slug, session.providerBuiltin ?? (slug !== AgentProvider.DSH))) return null;
    const pool = await db.providerPool.findFirst({
      where: { slug, ...usablePoolScope(ownerId) },
      select: { id: true, engine: true },
    });
    if (!pool) return null;
    // The inbox calls inside its session transaction. Holding this membership through delivery makes
    // pause and delivery ordered: either this turn was delivered before pause, or it sees the pause.
    const rows = pool.engine !== AgentProvider.CODEX && session.poolMemberProviderId
      ? await db.$queryRaw<Array<{ pausedUntil: Date | null }>>`
          SELECT "paused_until" AS "pausedUntil" FROM "provider_pool_member"
          WHERE "pool_id" = ${pool.id}::uuid AND "provider_id" = ${session.poolMemberProviderId}::uuid FOR SHARE`
      : session.poolCodexAccountId
        ? await db.$queryRaw<Array<{ pausedUntil: Date | null }>>`
            SELECT "paused_until" AS "pausedUntil" FROM "pool_codex_login"
            WHERE "pool_id" = ${pool.id}::uuid AND "account_id" = ${session.poolCodexAccountId} FOR SHARE`
        : session.poolKeyId
          ? await db.$queryRaw<Array<{ pausedUntil: Date | null }>>`
              SELECT "paused_until" AS "pausedUntil" FROM "pool_api_key"
              WHERE "pool_id" = ${pool.id}::uuid AND "id" = ${session.poolKeyId}::uuid FOR SHARE`
          : [];
    const pausedUntil = rows[0]?.pausedUntil;
    return pausedUntil && pausedUntil > now ? pausedUntil : null;
  }

  /**
   * When work on `slug` can next go to one of `ownerId`'s account pools, for the brakes that hold work
   * back instead of claiming it: TasksService.quotaGate, AutoRetryService's sweep, and the retry
   * RunnerApiController arms when a quota ends a turn. A pool's slug is in no runner's quota snapshot, so
   * each of them would otherwise read the pool as a quota it cannot see, and wait out a flat backoff or
   * one member's reset while another member has room.
   *
   * `now` while a member has room, the earliest member reset while every member is spent, and null when
   * `slug` is no pool of `ownerId` or the pool reports nothing to go by (pool-select.ts poolResumesAt).
   * Read from the members and the quota cache the claim below picks from, so a brake does not release
   * work the claim would then send to an account known to be spent.
   *
   * A Codex pool answers from its ChatGPT accounts the same way (pool-login-select.ts loginPoolResumesAt):
   * `now` while one can run, the first of them to come back while none can — an account's `spent_until`,
   * the reset the Codex backend named, and the resets of the windows its last reading says are used up —
   * and null while it holds none or OpenAI signed every one out, which no wait mends. Its API keys
   * (migration 0358) answer beside them, since every session of the pool runs on a key when no account
   * can: whichever of the two comes back first. That is one pool of one's own (migrations 0323/0324) and
   * one of somebody else's own `ownerId` was added to, whose accounts run their sessions too
   * (pool-credential-select.ts); a shared pool (0321) holds no account and answers from its keys alone
   * (pool-key-select.ts poolKeysResumeAt).
   */
  async accountPoolResumesAt(ownerId: string, slug: string, now: Date, personId = ownerId): Promise<Date | null> {
    // A built-in engine is never a pool.
    if (slug !== AgentProvider.DSH && isBuiltinProvider(slug)) return null;
    // With no quota cache there is nothing to judge an account pool by.
    const pool = this.planUsage ? await this.accountPool(ownerId, slug) : null;
    // A Codex pool of one's own is judged by its ChatGPT accounts (migration 0324) and its keys (0358), not by
    // a member's quota.
    if (pool?.engine === AgentProvider.CODEX) {
      return earliest(
        loginPoolResumesAt(pool.logins, now),
        poolKeysResumeAt(await sharedPoolKeyCandidates(this.prisma, pool.id, now), personId, now),
      );
    }
    if (pool) return poolResumesAt(pool.candidates, now);
    const shared = await this.sharedPoolOf(this.prisma, ownerId, slug);
    if (!shared) return null;
    return earliest(
      loginPoolResumesAt(shared.logins, now),
      poolKeysResumeAt(await sharedPoolKeyCandidates(this.prisma, shared.id, now), personId, now),
    );
  }

  /**
   * When a turn of a session on somebody else's Codex pool (migrations 0321/0358) that failed on its
   * credential is to be sent again — the gateway refused the key (switched off, refused or disabled by
   * OpenAI, its cap spent by the others, gone), OpenAI said it is out of budget or refused it, or the
   * ChatGPT account it runs on was spent or signed out — for the arm turn-complete and finalize put on a
   * failed run (RunnerApiController). `now` while another credential can take it, which the next claim
   * then chooses; the first reset while nothing can; null when nothing comes back by waiting.
   *
   * Null too when the credential the session is on can still run — the failure was not its, and the
   * ordinary rules apply — and when `session` is on no such pool. A rate limit is one of these only while
   * the gateway could wait it out: one that outlasted that wait leaves a short `throttled_until` on the
   * credential (migration 0382, providers/pool-gateway.service.ts), so the credential cannot run, and this
   * answers for it exactly as it does for a spent one. Decided from the accounts and the keys as the
   * database holds them, not from the words the engine ended with.
   *
   * `patienceMs` is the one thing the caller decides rather than the pool: when the credential the session
   * is already on comes back inside it, that moment is answered instead of the pool's — see
   * `worthWaitingFor` and `POOL_RATE_LIMIT_WAIT_MS`. Zero, the default, is the pool's own answer, which is
   * what every caller but the rate-limited retry wants.
   */
  async sharedPoolRetryAt(
    db: Prisma.TransactionClient | PrismaService,
    session: SpendingWork & {
      provider: string | null;
      providerBuiltin?: boolean;
      poolKeyId: string | null;
      poolCodexAccountId: string | null;
      model?: string | null;
    },
    now: Date,
    patienceMs = 0,
  ): Promise<Date | null> {
    if (!session.provider || isBuiltinProvider(
      session.provider, session.providerBuiltin ?? (session.provider !== AgentProvider.DSH),
    )) return null;
    const pool = await this.sharedPoolOf(db, session.ownerId, session.provider);
    if (!pool) return null;
    const person = spenderOf(session);
    const keys = await sharedPoolKeyCandidates(db, pool.id, now);
    const model = session.model?.trim() || null;
    // What the session is on: the ChatGPT account its row names (a pool of somebody else's own), else the
    // key. One on a credential that can still run failed on something else.
    const account = pool.logins.find((login) => login.accountId === session.poolCodexAccountId);
    if (account) {
      if (loginCanRun(account, now, model)) return null;
      const own = loginRunsAgainAt(account, now, model);
      if (worthWaitingFor(own, now, patienceMs)) return own;
    } else {
      const current = keys.find((key) => key.id === session.poolKeyId);
      if (current && keyCanRun(current, person, now)) return null;
      const own = current ? keyRunsAgainAt(current, person, now) : null;
      if (worthWaitingFor(own, now, patienceMs)) return own;
    }
    return earliest(loginPoolResumesAt(pool.logins, now, model), poolKeysResumeAt(keys, person, now));
  }

  /**
   * When a turn of a login-pool session that failed on its account is to be sent again — its usage limit
   * is reached (`spent_until`, which the gateway wrote before the 429 went back, or a window its last
   * reading says is used up), OpenAI signed it out, or it left the pool — for the arm turn-complete and
   * finalize put on a failed run (RunnerApiController), beside sharedPoolRetryAt: `now` while another
   * account can take it, which the next claim then moves the session to (resolveLoginPool); the first
   * account to come back while none can; null when none comes back by waiting.
   *
   * Null too when the account the session is on can still run — the failure was not the account's, and the
   * ordinary rules apply — and when `session` is on no login pool of its owner's. A rate limit counts among
   * the reasons only once the gateway could not wait it out and marked the account `throttled_until`
   * (migration 0382); a short one is waited out inside the request it was answered to, and moves nothing.
   * Decided from the accounts as the database holds them, not from the words the engine ended with.
   *
   * The pool's API keys (migration 0358) count beside its accounts: the owner's session runs on a key when
   * no account can (resolveLoginPool), so one on a key that can still run is null as one on an account is,
   * and another key that can run — or an account come back — is `now`.
   *
   * `patienceMs` is `sharedPoolRetryAt`'s: the moment the credential the session is already on comes back,
   * when that is near enough to be worth more than the move.
   */
  async loginPoolRetryAt(
    db: Prisma.TransactionClient | PrismaService,
    session: {
      ownerId: string;
      provider: string | null;
      providerBuiltin?: boolean;
      poolCodexAccountId: string | null;
      poolKeyId?: string | null;
      model?: string | null;
    },
    now: Date,
    patienceMs = 0,
  ): Promise<Date | null> {
    if (!session.provider || isBuiltinProvider(
      session.provider, session.providerBuiltin ?? (session.provider !== AgentProvider.DSH),
    )) return null;
    const pool = await this.accountPool(session.ownerId, session.provider, db);
    if (pool?.engine !== AgentProvider.CODEX) return null;
    const keys = await sharedPoolKeyCandidates(db, pool.id, now);
    const model = session.model?.trim() || null;
    if (session.poolCodexAccountId) {
      const current = pool.logins.find((login) => login.accountId === session.poolCodexAccountId);
      if (current && loginCanRun(current, now, model)) return null;
      const own = current ? loginRunsAgainAt(current, now, model) : null;
      if (worthWaitingFor(own, now, patienceMs)) return own;
    } else {
      const current = keys.find((key) => key.id === (session.poolKeyId ?? null));
      if (current && keyCanRun(current, session.ownerId, now)) return null;
      const own = current ? keyRunsAgainAt(current, session.ownerId, now) : null;
      if (worthWaitingFor(own, now, patienceMs)) return own;
    }
    return earliest(loginPoolResumesAt(pool.logins, now, model), poolKeysResumeAt(keys, session.ownerId, now));
  }

  /**
   * The Codex pool on `slug` `ownerId` runs on as one of its people — or, `ownerId` a team, the team's own
   * (usable-pools.ts sharedPoolScope) — or null: nobody else's is theirs to
   * name: a shared pool they are in (migration 0321), or a pool of somebody else's own its owner added
   * them to (migration 0358). Either may hold ChatGPT accounts — whoever in the pool signed each one in
   * (migration 0371) — and every person's sessions run on them (pool-credential-select.ts). A pool of
   * their own is not this but accountPool's (resolveLoginPool). `logins` are the pool's accounts, oldest
   * first, as choosing reads them.
   */
  private async sharedPoolOf(db: Prisma.TransactionClient | PrismaService, ownerId: string, slug: string) {
    const pool = await db.providerPool.findFirst({
      where: {
        slug,
        ...sharedPoolScope(ownerId),
      },
      select: { id: true, label: true, ownKeyFirst: true, ownerId: true, shared: true },
    });
    if (!pool) return null;
    return { ...pool, logins: await poolLogins(db, pool.id) };
  }

  /**
   * Why `slug`, one of `ownerId`'s account pools, can take no session at all — it has no members, or
   * none that can run (selectPoolMember's UNAVAILABLE: each disabled, turned away by the pool's
   * admission, or refused by the endpoint) — or null when one can, or when `slug` names no pool of
   * theirs. The doors that write a provider onto a session or a task refuse such a pool with this:
   * taken, its claim could only run on the Claude default, the runner's own login.
   *
   * A pool whose members are all spent is not refused. It waits for the first of them to reset, as
   * the claim and the brakes above already make it.
   *
   * A pool of somebody else's own `ownerId` was added to (migration 0358, and 0321's shared pools too
   * since 2026-10-03): every session of it runs on its ChatGPT accounts first — whoever in the pool signed
   * each one in (migration 0371) — and on its API keys while none can, so it is refused only while
   * neither can run (codexPoolUnavailableReason). A pool holding no account at all is refused in the
   * keys' own words (sharedPoolUnavailableReason) — it has none, or each is switched off or refused by
   * OpenAI — and not when its keys are only spent to their share caps, which come back on the first of
   * the month.
   */
  async accountPoolRefusal(
    ownerId: string,
    slug: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<string | null> {
    const pool = await this.accountPool(ownerId, slug, db);
    if (!pool) {
      const shared = await this.sharedPoolOf(db, ownerId, slug);
      if (!shared) return null;
      const keys = await db.poolApiKey.findMany({
        where: { poolId: shared.id },
        orderBy: { id: 'asc' },
        select: { label: true, enabled: true, state: true },
      });
      if (shared.logins.length === 0) return sharedPoolUnavailableReason(shared.label, keys);
      const account = shared.logins.find((login) => login.state === 'ACTIVE') ?? shared.logins[0] ?? null;
      return codexPoolUnavailableReason(shared.label, account, keys, account?.userId === ownerId);
    }
    // A Codex pool of the owner's own (migration 0323) has no members to choose from: its accounts are the
    // credential, and it takes a session exactly while one of them is ACTIVE, which the claim can put the
    // session on — or, with none, while one of its API keys (migration 0358) is switched on and unrefused,
    // which the claim puts it on instead. Every account signed out (named by the oldest), or nobody signed
    // in yet, with no such key, refuses it here, where the person can act on the reason. A quota that has
    // not been read is not that and does not appear here at all; nor does a spent one, which is waited for.
    if (pool.engine === AgentProvider.CODEX) {
      const keys = await db.poolApiKey.findMany({ where: { poolId: pool.id }, select: { enabled: true, state: true } });
      const account = pool.logins.find((login) => login.state === 'ACTIVE') ?? pool.logins[0] ?? null;
      return codexPoolUnavailableReason(pool.label, account, keys, account?.userId === ownerId);
    }
    if (selectPoolMember(pool.candidates, null, new Date()).kind !== 'UNAVAILABLE') return null;
    return poolUnavailableReason(pool.label, pool.rows);
  }

  /**
   * `ownerId`'s account pool on `slug`: its name, its member rows, and the ones a claim may choose from
   * (isPoolCandidate) as candidates with their quota as the cache has it. Null when `slug` names no pool
   * of theirs — and when it names a shared pool (migration 0321), whose keys are no members of this kind.
   */
  private async accountPool(ownerId: string, slug: string, db: Prisma.TransactionClient = this.prisma) {
    const pool = await db.providerPool.findFirst({
      where: { slug, ownerId, shared: false },
      select: {
        id: true,
        label: true,
        engine: true,
        // A `codex` pool's rule for choosing among its API keys (migration 0358), as a shared pool's.
        ownKeyFirst: true,
        members: {
          where: { ownerId },
          orderBy: { provider: { slug: 'asc' } },
          select: { provider: true, pausedUntil: true },
        },
      },
    });
    if (!pool) return null;
    const rows = pool.members.map((member) => ({ ...member.provider, pausedUntil: member.pausedUntil }));
    // A member no claim may choose is no candidate, and nobody asks after its quota.
    const candidates = rows
      .filter(isPoolCandidate)
      .map((row) => {
        const standing = this.planUsage?.usageStanding(row) ?? null;
        return {
          row,
          pausedUntil: row.pausedUntil,
          usage: this.planUsage?.snapshot(row) ?? null,
          refused: standing === 'KEY_REFUSED',
          usageUnreadable: standing === 'USAGE_UNKNOWN',
        };
      });
    return {
      id: pool.id,
      label: pool.label,
      engine: pool.engine,
      ownKeyFirst: pool.ownKeyFirst,
      logins: await poolLogins(db, pool.id),
      rows,
      candidates,
    };
  }

  /**
   * The member an account pool dispatches this claim on (providers/pool-select.ts), or null when `slug`
   * names no pool of this session's owner or none of its members can run. A pool of theirs with none that
   * can run dispatches on the Claude default (each door's `poolFallback`), so a pool emptied under a
   * session never fails the claim; a slug that names no pool of theirs — another owner's, or one deleted —
   * is never claimed at all (trySessionClaim), and waits as PROVIDER_UNAVAILABLE_ERROR.
   *
   * A pool is personal: only its owner's sessions resolve it, or naming its slug would spend another
   * user's keys. The member chosen is recorded on the session, which is what the next claim stays on,
   * and a move off another member records the line the transcript owes for it — carried by the next
   * engine start event the runner reports (RunnerApiController.events). So does a claim that finds the
   * pool with no member that can run: every one of those starts an engine on the runner's own login, and
   * says so — naming the pool — rather than leave that to be discovered from a quota that never moved.
   * It records no member, since the run is on none of them.
   *
   * Every door that builds a pool session's engine environment resolves it here — this claim, the
   * reclaim a restarted runner rebuilds the session from, and the reload a provider switch re-spawns it
   * with (RunnerApiController) — so none of them lands on another member, or on the runner's own login.
   * `db` is the caller's client: the reload runs inside the transaction that holds this session's row.
   */
  async resolvePoolMember(
    db: Prisma.TransactionClient | PrismaService,
    session: { id: string; ownerId: string; poolMemberProviderId: string | null },
    slug: string,
    atClaim = false,
  ) {
    const pool = await this.accountPool(session.ownerId, slug, db);
    // A Codex pool of one's own has no members to choose: it is resolveLoginPool's.
    if (!pool || pool.engine === AgentProvider.CODEX) return null;
    const now = new Date();
    const { rows, candidates } = pool;
    // A member that account health takes out is skipped while another can run (§9 "Claude pool"), as bestPoolMember
    // skips it when routing; with every one out the pool is chosen from as before. Not the member this run is
    // the trial of.
    const health = candidates.length > 1 ? await healthIndexFor(this.prisma, session.ownerId, now, session.id) : new Map();
    const blockedMember = (id: string | null | undefined) => !!id && subjectBlocked(health, { type: 'provider', providerId: id });
    const chosen = choosePoolMember(
      withoutBlocked(
        candidates,
        (candidate) => blockedMember(candidate.row.id),
        (candidate) => !candidate.refused && !(candidate.pausedUntil && candidate.pausedUntil > now),
      ),
      session.poolMemberProviderId,
      now,
    );
    if (!chosen && candidates.some((candidate) => candidate.pausedUntil && candidate.pausedUntil > now)) {
      const pausedUntil = await this.accountPoolPausedUntil(session.ownerId, slug, now, db);
      throw new ConflictException({ code: 'POOL_ACCOUNT_PAUSED', message: 'The pool accounts are paused', pausedUntil: pausedUntil?.toISOString() });
    }
    if (!chosen) {
      await db.session.update({
        where: { id: session.id },
        data: { poolMemberProviderId: null, poolSwitchNotice: poolFallbackNotice(pool) },
      });
      return null;
    }
    if (chosen.id === session.poolMemberProviderId) return chosen;
    const previous = rows.find((row) => row.id === session.poolMemberProviderId);
    const standing = candidates.find((candidate) => candidate.row.id === previous?.id);
    await db.session.update({
      where: { id: session.id },
      data: {
        poolMemberProviderId: chosen.id,
        // The first member a session runs on is where it starts, not a move.
        ...(session.poolMemberProviderId
          ? {
              // Health's reason, never "paused": nobody paused it.
              poolSwitchNotice: previous && blockedMember(previous.id) ? `Switched to ${chosen.label} — ${previous.label} needs action` : poolSwitchNotice(
                chosen,
                previous
                  ? {
                      label: previous.label,
                      enabled: previous.enabled,
                      pausedUntil: previous.pausedUntil,
                      usage: standing?.usage ?? null,
                      refused: standing?.refused ?? false,
                    }
                  : null,
                now,
              ),
            }
          : {}),
      },
    });
    if (atClaim && previous?.pausedUntil && previous.pausedUntil > now) {
      await new PoolNotices(this.prisma, this.realtime).carrier(session.id, slug);
    }
    return chosen;
  }

  /**
   * What a session on a Codex pool of its owner's own (migrations 0323/0324) dispatches as, or null when
   * `slug` names no such pool of this session's owner — nobody else's session is handed its gateway, a
   * token or anything about its account.
   *
   * The engine gets the pool gateway as its OpenAI endpoint and a session token minted here as its key
   * (shared-pool.ts sharedPoolExecRow) — never the login, which only the gateway ever reads, decrypts or
   * refreshes. The account the session runs on is chosen here (pool-credential-select.ts, by
   * pool-login-select.ts chooseLoginAccount: the one it is on while that can run, else the one that can
   * whose quota resets soonest, else it stays) and recorded on the session (`pool_codex_account_id`),
   * which is how a session says which account it ran on — and, since migration 0355, the only thing that
   * says it: the token names no account, and the gateway sends every request of the token on whichever
   * account its session is on then, so an engine warm on an older token follows the move with nothing
   * re-spawned. A pool holding no account still dispatches here, and the gateway answers why — rather than
   * on the runner's own login, which is exactly what a login pool is not.
   *
   * A move off another account records the line the transcript owes for it (loginSwitchNotice), in place
   * of the one the gateway owed when that account was spent or signed out — "Switched to …" says why. At
   * the claim (`atClaim`), a line owed either way is given its carrier, as resolveSharedPool's is; the
   * reclaim and the reload re-spawn their engine, whose own start carries it.
   *
   * The pool may hold API keys beside its accounts (migration 0358), and its owner's session runs on one
   * of them while none of its accounts can run — the key pool-key-select.ts chooses for the owner, as for
   * any person of a shared pool — recorded as `pool_key_id`, with `pool_codex_account_id` cleared, and back
   * on an account at the first claim that finds one that can (pool-credential-select.ts). The
   * gateway sends on whichever of the two the session names: the token is the same login pool token
   * either way, and authenticates (pool, owner, session) alone. With neither able to run, the session
   * stays on what it is on. Each move says so, as a move between accounts does.
   *
   * Every door that builds such a session's engine environment resolves it here — the claim, a restarted
   * runner's reclaim, a provider-switch reload (RunnerApiController) — and each mints its own token.
   * `db` is the caller's client: the reload runs inside the transaction that holds this session's row.
   *
   * A Claude Code session (`engine` claude) on such a pool, with ORBIT_CLAUDE_CODEX_LOGIN_GATEWAY on, is chosen
   * an account the same way, among the accounts its owner signed in themselves and never the pool's API keys
   * (decision D4: no other person's account), and dispatches as codexLoginClaudeExecRow: /api/gw/anthropic with
   * the same pool session token. With the switch off it dispatches as before, which Claude Code cannot run.
   */
  async resolveLoginPool(
    db: Prisma.TransactionClient | PrismaService,
    session: {
      id: string;
      ownerId: string;
      poolCodexAccountId: string | null;
      poolKeyId: string | null;
      poolSwitchNotice?: string | null;
      model?: string | null;
    },
    slug: string,
    atClaim = false,
    engine?: AgentProvider | null,
    modelContext?: { runtimeDefaultModels?: unknown; modelCatalog?: unknown },
  ): Promise<ModelProviderRow | null> {
    const pool = await this.accountPool(session.ownerId, slug, db);
    if (pool?.engine !== AgentProvider.CODEX) return null;
    const now = new Date();
    const claude = engine === AgentProvider.CLAUDE && claudeCodexLoginEnabled();
    const poolLoginsForSession = claude ? pool.logins.filter((login) => login.userId === session.ownerId) : pool.logins;
    const keys = claude ? [] : await sharedPoolKeyCandidates(db, pool.id, now);
    const offered = poolOfferedModels(
      poolLoginsForSession.map((login) => ({
        state: login.state, plan: login.plan ?? null, models: login.models, modelsPlan: login.modelsPlan ?? null,
      })),
      poolKeyCanRun(keys),
    );
    const model = session.model?.trim()
      || (modelContext ? runtimeOfferedDefault(AgentProvider.CODEX, offered, modelContext) : undefined)
      || null;
    // A ChatGPT account that account health takes out is skipped while another can run (§9 "Codex pool"); with every
    // one out they are chosen from as before. Not the account this run is the trial of.
    const health = pool.logins.length > 1 ? await healthIndexFor(this.prisma, session.ownerId, now, session.id) : new Map();
    const blockedLogin = (accountId: string | null) =>
      !!accountId && subjectBlocked(health, { type: 'pool-login', poolId: pool.id, accountId });
    const logins = withoutBlocked(
      poolLoginsForSession,
      (login) => blockedLogin(login.accountId),
      (login) => loginCanRun(login, now, model),
    );
    // accountPool found it as a pool of the session's owner's own, never a shared one: its accounts first.
    const choice = choosePoolCredential(
      {
        ownerId: session.ownerId,
        accounts: logins,
        keys,
        ownKeyFirst: pool.ownKeyFirst,
      },
      { ownerId: session.ownerId, accountId: session.poolCodexAccountId, keyId: session.poolKeyId },
      now,
      model,
    );
    const { chosen, next } = choice;
    // Moved off an account health took out, which is then not among the accounts chosen from: the line says why in
    // health's terms rather than that the account left the pool.
    const left = !blockedLogin(session.poolCodexAccountId) || logins.some((login) => login.accountId === session.poolCodexAccountId)
      ? null
      : pool.logins.find((login) => login.accountId === session.poolCodexAccountId);
    const notice = left && choice.notice
      ? choice.notice.replace(' — the previous account is no longer in this pool', ` — ${accountName(left)} needs action`)
      : choice.notice;
    if (!chosen) {
      const pausedUntil = await this.accountPoolPausedUntil(session.ownerId, slug, now, db);
      if (pausedUntil) throw new ConflictException({
        code: 'POOL_ACCOUNT_PAUSED', message: 'The pool accounts are paused', pausedUntil: pausedUntil.toISOString(),
      });
    }
    if (next.accountId !== session.poolCodexAccountId || next.keyId !== session.poolKeyId) {
      await db.session.update({
        where: { id: session.id },
        data: {
          poolCodexAccountId: next.accountId,
          poolKeyId: next.keyId,
          ...(notice ? { poolSwitchNotice: notice } : {}),
        },
      });
    }
    const token = await mintPoolLoginToken(
      db,
      { poolId: pool.id, userId: session.ownerId, sessionId: session.id },
      now,
    );
    // The line is said before the turn this claim runs: a resident engine starts nothing, so it is handed
    // a reload that changes nothing and answers it with a `resumed` that carries the line (pool-notice.ts).
    if (atClaim && (notice || session.poolSwitchNotice)) {
      await new PoolNotices(this.prisma, this.realtime).carrier(session.id);
    }
    return claude ? codexLoginClaudeExecRow(token, offered) : sharedPoolExecRow(token, offered);
  }

  /**
   * What a session on somebody else's Codex pool dispatches as, or null when `slug` names no pool this
   * session's owner is one of its people of — which then dispatches as a deleted provider does, exactly
   * as a slug nothing holds. Such a pool is reached by its people only: nobody else's session is handed
   * its gateway, a token or anything about its credentials.
   *
   * The engine gets the pool gateway as its OpenAI endpoint and a session token minted here as its key
   * (shared-pool.ts sharedPoolExecRow) — never a key or a login of the pool, which only the gateway ever
   * reads. The credential this session's requests go out on is chosen here (pool-credential-select.ts)
   * and recorded on the session for the gateway: `poolCodexAccountId` for one of the pool's ChatGPT
   * accounts (2026-10-03 — they run the people its owner added too, not its owner's sessions alone), or
   * `poolKeyId` for one of its API keys, which is what a shared pool (migration 0321) holds and what any
   * session falls to while no account can run. Within each kind the rules are pool-login-select.ts's and
   * pool-key-select.ts's. When nothing can run the session stays on the credential it had (null for one
   * that never had any), which the gateway answers with the reason, and moves at the first claim that
   * finds one that can — so a move after a wait still says what it left. Every door that builds such a
   * session's engine environment resolves it here — this claim, a restarted runner's reclaim and a
   * provider-switch reload (RunnerApiController) — and each mints its own token, since only a hash is
   * kept and a new process needs the token in its environment.
   * `db` is the caller's client: the reload runs inside the transaction that holds this session's row.
   *
   * A move off another credential records the line the transcript owes for it (pool-key-select.ts
   * poolKeySwitchNotice, pool-login-select.ts's account lines), carried by the next engine start event the
   * runner reports, as a pool of one's own accounts are. The gateway moves no session itself, so every
   * move happens here — and a claim may land on a resident engine, which starts nothing and so reports no
   * such event. `atClaim` says this is the claim, and a move then also queues a `reload` that changes
   * nothing (pool-notice.ts PoolNotices.carrier): the resident engine answers it with a `resumed`, which
   * carries the line, ahead of the message it runs on the new credential. The reclaim and the reload
   * re-spawn their engine, whose own start carries it.
   *
   * The token is a person's (`pool_gateway_token`), never a login pool's, whose table names nobody but a
   * pool's owner: a session of somebody the owner added runs on that pool's accounts without any token
   * row of its own naming one (migration 0355 — the token names no account at all, and the gateway sends
   * on whichever credential the session is on when the request arrives).
   */
  async resolveSharedPool(
    db: Prisma.TransactionClient | PrismaService,
    session: SpendingWork & {
      id: string;
      poolKeyId: string | null;
      poolCodexAccountId: string | null;
      poolSwitchNotice?: string | null;
      model?: string | null;
    },
    slug: string,
    atClaim = false,
    modelContext?: { runtimeDefaultModels?: unknown; modelCatalog?: unknown },
  ): Promise<ModelProviderRow | null> {
    const pool = await this.sharedPoolOf(db, session.ownerId, slug);
    if (!pool) return null;
    const person = spenderOf(session);
    const now = new Date();
    const keys = await sharedPoolKeyCandidates(db, pool.id, now);
    const offered = poolOfferedModels(
      pool.logins.map((login) => ({
        state: login.state, plan: login.plan ?? null, models: login.models, modelsPlan: login.modelsPlan ?? null,
      })),
      poolKeyCanRun(keys),
    );
    const model = session.model?.trim()
      || (modelContext ? runtimeOfferedDefault(AgentProvider.CODEX, offered, modelContext) : undefined)
      || null;
    // This person's sessions run on the pool's ChatGPT accounts first — whoever in the pool signed each
    // one in (migration 0371) — and on its keys when none can run (pool-credential-select.ts).
    const { chosen, next, notice } = choosePoolCredential(
      {
        ownerId: pool.ownerId,
        accounts: pool.logins,
        keys,
        ownKeyFirst: pool.ownKeyFirst,
      },
      { ownerId: person, accountId: session.poolCodexAccountId, keyId: session.poolKeyId },
      now,
      model,
    );
    if (!chosen) {
      const pausedUntil = await this.accountPoolPausedUntil(session.ownerId, slug, now, db, person);
      if (pausedUntil) throw new ConflictException({
        code: 'POOL_ACCOUNT_PAUSED', message: 'The pool accounts are paused', pausedUntil: pausedUntil.toISOString(),
      });
    }
    if (next.keyId !== session.poolKeyId || next.accountId !== session.poolCodexAccountId) {
      await db.session.update({
        where: { id: session.id },
        data: {
          poolKeyId: next.keyId,
          poolCodexAccountId: next.accountId,
          ...(notice ? { poolSwitchNotice: notice } : {}),
        },
      });
    }
    // The line is said before the turn this claim runs: a resident engine starts nothing, so it is handed
    // a reload that changes nothing and answers it with a `resumed` that carries the line (pool-notice.ts)
    // — the one this choosing wrote, or the one the gateway left when the account it is on was spent or
    // signed out and no other can run.
    if (atClaim && (notice || session.poolSwitchNotice)) {
      await new PoolNotices(this.prisma, this.realtime).carrier(session.id);
    }
    const token = await mintPoolGatewayToken(
      db,
      { poolId: pool.id, userId: person, sessionId: session.id },
      now,
    );
    return sharedPoolExecRow(token, offered);
  }

  /**
   * How to ASK the authority, read live — as opposed to WHAT is being asked, which is frozen on the
   * session row (§3.2's nine columns).
   *
   * The remote's local name and the machine a `RUNNER_LOCAL` authority names are not part of the
   * frozen selector, so they are read from the binding at claim time. A binding that has since been
   * deleted returns null and the snapshot falls back to `origin`: `sourceCodebaseId` carries no
   * foreign key precisely so that deleting a binding cannot rewrite a snapshot already frozen
   * against it, which means this lookup has to tolerate the row being gone.
   */
  private async sourceBinding(
    codebaseId: string | null,
  ): Promise<{ remoteName: string; authorityRunnerId: string | null } | null> {
    if (!codebaseId) return null;
    return this.prisma.projectCodebase.findUnique({
      where: { id: codebaseId },
      select: { remoteName: true, authorityRunnerId: true },
    });
  }

  /**
   * Has a Claude process ever run on this runtime session id? Every event Claude streams
   * carries the id of the conversation it opened, so one such event means the local session
   * file exists (and if this runner is not the machine that has it, the runner rebuilds it
   * from Orbit's events before resuming — see transcript_rebuild.go).
   *
   * Ordered by seq so the lookup walks the session's events from the start: the runtime's
   * `init` is the second event of a run, so the match is found immediately.
   */
  private async claudeConversationOpened(
    sessionId: string,
    runtimeSessionId: string,
  ): Promise<boolean> {
    const opened = await this.prisma.runEvent.findFirst({
      where: {
        sessionId,
        type: 'system',
        payload: { path: ['sessionId'], equals: runtimeSessionId },
      },
      orderBy: { seq: 'asc' },
      select: { id: true },
    });
    return opened !== null;
  }
}

/**
 * A pool's ChatGPT logins as choosing reads them, oldest first — each signed in by whichever person of
 * the pool contributed it (migration 0371), so they hang off no relation of the pool's row. Never a token
 * or a ciphertext: none is selected.
 */
async function poolLogins(
  db: Prisma.TransactionClient | PrismaService,
  poolId: string,
): Promise<Array<LoginAccount & { userId: string }>> {
  const rows = await db.poolCodexLogin.findMany({
    where: { poolId },
    orderBy: [{ createdAt: 'asc' }, { accountId: 'asc' }],
    select: {
      accountId: true, userId: true, email: true, state: true, spentUntil: true, throttledUntil: true, pausedUntil: true,
      usage: true, plan: true, models: true, modelsPlan: true,
    },
  });
  return rows.map((login) => ({ ...login, usage: login.usage as PlanUsageSnapshot | null }));
}

/** The earlier of two times, either of which may be none: when the first of two things comes back. */
function earliest(a: Date | null, b: Date | null): Date | null {
  return a && b ? (a.getTime() <= b.getTime() ? a : b) : (a ?? b);
}

/**
 * Whether a session is better off waiting on the credential it is already on than taking the pool's
 * answer — the bit of the retry that is the caller's to ask for, not the pool's.
 *
 * `at` is when that credential can run again, and `patienceMs` 0 says no wait is worth anything: the callers
 * that arm a session off a credential that cannot run at all (spent, signed out, refused) want the pool's
 * answer, which is a move when another credential can take the session. A rate limit passes a patience
 * instead, because what a move costs is the prompt cache (see `POOL_RATE_LIMIT_WAIT_MS`).
 */
function worthWaitingFor(at: Date | null, now: Date, patienceMs: number): at is Date {
  return at !== null && at.getTime() > now.getTime() && at.getTime() - now.getTime() <= patienceMs;
}
