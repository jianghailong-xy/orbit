import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type {
  ClaudeRegionCheckRequest,
  DirProbeAnswer,
  RunnerResourcesAnswer,
  InstallEngine,
  LoginEngine,
  ReportedEngine,
  RunnerAccountRemoveSession,
  RunnerAccountRemoveState,
  RunnerClaudeAccountSwapState,
  RunnerClaudeHistoryResult,
  RunnerEngineAccount,
  RunnerInstallState,
  RunnerLoginState,
  SlashCommandInfo,
  RunnerUpdateTurn,
  WorktreeReclaimAnswer,
} from '@orbit/shared';
import { acceptsBetaUpdates, CLAUDE_REGION_UNSUPPORTED, CLAUDE_REGION_V1, SELF_UPDATE_NOW_V1, SELF_UPDATE_POSTPONE_V1, TEAM_CLOUD_MACHINE_NO_SIGN_IN, WORKTREE_RECLAIM_CAPABILITY } from '@orbit/shared';
import { loginStateOf } from './login-state';
import type {
  RunnerSelfUpdateNowRequest,
  RunnerSelfUpdateNowResponse,
  RunnerSelfUpdatePostponeRequest,
  RunnerSelfUpdatePostponeResponse,
} from '@orbit/shared';
import { type AccountRole, Prisma } from '@prisma/client';
import { generateToken, sha256 } from '../common/crypto.util';
import { randomUUID } from 'crypto';
import { agentFixesOf } from './attention-fix';
import { namedRunnerEngines, sanitizeEngineUpdateDismissals, sanitizeFormerDefaults, sanitizeRunnerEngines, usedPlanUsage, usedRunnerEngines } from '../common/runner-engines';
import {
  antigravityGoogleLoginRefusal,
  antigravitySignInUnderWay,
  antigravityState,
} from '../common/antigravity-readiness';
import { sanitizeRuntimeDefaultModels } from '../common/runtime-model';
import { sanitizeRunnerSelfUpdate } from '../common/runner-self-update';
import { drainWaitingOf } from '../common/runner-drain-waiting';
import { postponeUntil } from './self-update-postpone';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import {
  CLAUDE_ACCOUNT_REMOVE_V1,
  ANTIGRAVITY_ACCOUNT_REMOVE_V1,
  CODEX_ACCOUNT_REMOVE_V1,
  CURSOR_ACCOUNT_LOGIN_V1,
  CURSOR_ACCOUNT_REMOVE_V1,
  CURSOR_LOGIN_TOO_OLD,
  KIMI_ACCOUNT_REMOVE_V1,
  LOGIN_RELAY_TIMEOUT_MS,
  accountLoginTooOld,
  loginRelayTimeoutMs,
} from '../runner-api/runner-api.controller';
import { CURSOR_RUNNER_UPGRADE_ERROR, GROK_RUNNER_UPGRADE_ERROR, PI_RUNNER_UPGRADE_ERROR, runnerKnowsEngine } from '../runner-api/runner-provider-support';
import { RunnerReleaseFeed } from '../runner-api/runner-release-feed';
import { loginCodeRelay } from './login-code-relay';
import { engineKeepsAccounts, isLoginEngine } from '../common/runner-engines';
import { ENGINE_LABELS } from '../sessions/engine-signin-preflight';
import { ACCOUNT_ID_PATTERN, CreateEnrollmentTokenDto, StartLoginDto, UpdateRunnerDto } from './dto';
import { runnerSettingsData } from './runner-settings';
import { accountPauseUntil } from '../common/account-pause';
import { refuseManagedRunnerRotation } from '../managed-runners/managed-runner-delete';
import { deleteRunnerWithWorkspaces } from './runner-deletion';
import { SHARED_RUNNER, sharedRunnerNotice } from './added-runner';
import { NO_MACHINE_LOGIN_V1 } from './added-runners.service';
import { clampedManagedConcurrency, managedConcurrencyCeiling, managedRunnerConcurrencyCeiling } from '../managed-runners/managed-runner-concurrency';
import { cloudMachineTierOf } from '../managed-runners/managed-runner-size';
import { BILLED } from '../accounts/billing';
import { MANAGED_RUNNER_GATE, type ManagedRunnerGate } from '../managed-runners/managed-runner-gate';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { assignMachine, canEnsureOwnCloudMachine, teamMachineDefaultName } from '../managed-runners/team-machines';
import { RUNNER_BEATS, RUNNER_PRESENCE, runnerIsOnline, runnerPresentAt } from './runner-presence';
import { runningSessionCounts } from './runner-background-holders';
import {
  hasRunnerActiveWork,
  queuedSessionGatesByRunner,
  resolveRunnerQueuedCapacity,
  runnerIntegrationJobCounts,
  runnerIntegrationJobsView,
} from './runner-capacity';
import { runnerResourcesAnswerOf } from './runner-resources';
import { DIR_PROBE_MAX_PATH, dirProbeAnswerOf, sanitizeProbeRepoUrl } from './dir-probe';
import { worktreeReclaimAnswerOf } from './worktree-reclaim';
import { isInternalAddress } from '../shared/public-surface.guard';
import { blockedRunnerRegion, claudeRegionSignInRefusal, regionMachineName, runnerRegionView } from './runner-region';
import { activeSessionsOn, engineHealthWithActiveSessions } from '../providers/active-sessions';
import { CLAUDE_ACCOUNT_MOVE_V1 } from '../providers/account-move-capability';
import {
  CLAUDE_ACCOUNT_SWAP_BUSY,
  CLAUDE_ACCOUNT_SWAP_TOO_OLD,
  CLAUDE_ACCOUNT_SWAP_V1,
  claudeAccountSwapStateOf,
  claudeAccountSwapWaitingOf,
} from './claude-account-swap';
import { openCodeKeyRows, runsOnOpenCode } from '../providers/custom-provider';
import { loginsFor, RUNNER_LOGINS } from '../providers/runner-logins';
import { ACCOUNT_SIGN_OUT_V1, assertTheirLogin, isTeams, MEMBER_LOGINS, memberLogins, teamSignIn, WHOSE_LOGINS } from './team-logins';
import { LEGACY_STATUS_SELECT, legacySessionStatus, readLandingSettlements } from '../sessions/session-legacy-words';
import { turnStateFilter } from '../sessions/session-turn-state';
import { roleCovers } from '../auth/team-role';
import { seenWhere, seesAll, viewerFrom, visibleSql, type WorkReader } from '../auth/work-visibility';
import { importForkSessionId } from '../sessions/import-fork';
import { type AuditActor, type By, changedFields, recordForTeam } from '../accounts/team-audit';
import { checkRegisteredRunnerLimit, lockRegisteredRunnerAccount, recordRegisteredRunnerLimit } from '../accounts/billing-limits';
import { billingEnabled } from '../accounts/billing-switch';

// Cap device-enrollment userCode lookups per user, so an authenticated insider
// cannot brute-force another user's pending enrollment code online.
const DEVICE_LOOKUP_WINDOW_MS = 5 * 60_000;
const DEVICE_LOOKUP_MAX = 20;
/** The phases whose Update card offers Update Now…, whose confirm names the turns it interrupts. */
const UPDATE_TURNS_PHASES = new Set<string>(['available', 'draining', 'postponed']);

/** The activity row a Later writes (RunnersService.postponeSelfUpdate): who put which runner's update off, until when. */
export const RUNNER_SELF_UPDATE_POSTPONED_ACTIVITY = 'runner.self_update.postponed';
/** The activity row an Update Now writes (RunnersService.updateSelfNow): who had which runner interrupt which turns. */
export const RUNNER_SELF_UPDATE_NOW_ACTIVITY = 'runner.self_update.now';

/** 409: another member's sign-in or sign-out is under way on a team's runner, which carries one at a time. */
export const RUNNER_RELAY_BUSY = 'RUNNER_RELAY_BUSY';
/** Where a sign-in is not over yet (`Runner.loginStatus`). */
const SIGN_IN_UNDER_WAY = new Set(['pending', 'awaiting_code', 'awaiting_approval', 'cancelling']);
/**
 * Who reads a team's runners, beside what of its work they see (WorkReader): the accounts they signed in there are listed
 * to them, as a viewer too, and to an admin whose each login is.
 */
interface RunnerReader { actorId: string; role?: AccountRole }

/** A runner's sign-in as somebody sees it whose it is not: none. */
const NO_SIGN_IN = {
  loginStatus: null, loginEngine: null, loginAccount: null, loginUrl: null, loginUserCode: null, loginMessage: null, loginAt: null,
};

@Injectable()
export class RunnersService {
  private readonly logger = new Logger(RunnersService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Optional, and last, for the specs that build this service on a bare Prisma: without it a
    // sign-in still reaches the runner, on its next heartbeat instead of at once.
    @Optional() private readonly realtime?: RealtimeService,
    // The managed runner runtime, for the profile a managed runner's concurrency ceiling is read from
    // (managed-runner-concurrency.ts). Absent, as on a server with the switch off, no ceiling is applied.
    @Optional() @Inject(MANAGED_RUNNER_RUNTIME) private readonly managedRuntime?: ManagedRunnerRuntime | null,
    // What /dl publishes, for `betaHeld` on self-managed runners (docs/runner-beta-updates-design.md §2).
    // Absent in specs that build this service without it: no runner is marked betaHeld.
    @Optional() private readonly releases?: RunnerReleaseFeed,
    @Optional() @Inject(MANAGED_RUNNER_GATE) private readonly managedGate?: ManagedRunnerGate,
  ) {}

  private readonly deviceLookups = new Map<string, number[]>();

  /** Throttle per-user userCode lookups to defeat online enumeration. */
  private rateLimitDeviceLookup(userId: string): void {
    const now = Date.now();
    const recent = (this.deviceLookups.get(userId) ?? []).filter(
      (t) => now - t < DEVICE_LOOKUP_WINDOW_MS,
    );
    if (recent.length >= DEVICE_LOOKUP_MAX) {
      throw new HttpException(
        'too many enrollment lookups, slow down',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.deviceLookups.set(userId, recent);
  }

  async listRunners(reader: WorkReader, member?: RunnerReader) {
    return this.runnerViews(reader, member);
  }

  /** One of this owner's runners, in exactly the shape the list gives each of them. */
  async getRunner(reader: WorkReader, id: string, member?: RunnerReader) {
    const [runner] = await this.runnerViews(reader, member, id);
    if (!runner) throw new NotFoundException('runner not found');
    return runner;
  }

  private async runnerViews(reader: WorkReader, { actorId, role }: Partial<RunnerReader> = {}, id?: string) {
    const { ownerId, people: [viewer] } = viewerFrom(reader);
    const person = actorId ?? viewer;
    const rows = await this.prisma.runner.findMany({
      where: { ownerId, ...(id ? { id } : {}) },
      orderBy: [
        { position: { sort: 'asc', nulls: 'last' } },
        { enrolledAt: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        name: true,
        displayName: true,
        hostname: true,
        labels: true,
        status: true,
        maxConcurrent: true,
        version: true,
        // When it was last heard from (runners/runner-presence.ts), shown as `lastHeartbeatAt`, and the
        // sessions its background jobs hold slots for, which `activeSessions` counts while it is online.
        ...RUNNER_BEATS,
        presence: {
          select: {
            ...RUNNER_PRESENCE,
            backgroundJobSessionIds: true,
            subagentSlots: true,
            queuedSubagentRunIds: true,
          },
        },
        enrolledAt: true,
        position: true,
        availableCommands: true,
        availableSkills: true,
        // Latest provider plan-usage snapshot; passed straight through to the UI (it
        // rides `...r` below, unlike commands/skills which get renamed).
        planUsage: true,
        // Runtime model catalog reported by the runner (Codex model picker source).
        modelCatalog: true,
        // Runtime defaults reported by the runner heartbeat. This is capability state, not a
        // user-editable Runner setting.
        runtimeDefaultModels: true,
        // Same: reported, not configured. Withdraws Bypass from this machine's Mode pickers, which
        // is the only reason clients need to know (see ROOT_REFUSED_PERMISSION_MODES).
        runsAsRoot: true,
        // Reported too: why this runner is or isn't updating itself, for its card on Infrastructure
        // and its Update Runner Now. Re-sanitized below, null for a runner that does not report it.
        selfUpdate: true,
        // The runner page's Capacity › Keep Free reads the floor it writes (PATCH minFreeDiskMb),
        // and About › Repos Folder shows where this machine clones to (reported, not configured).
        minFreeDiskMb: true,
        reposRoot: true,
        // Where `orbit register` ran: the folder a machine's first workspace is offered, once the
        // directory probe has found it there (docs/first-workspace-contract.md §1).
        registerDir: true,
        // What Codex rate-limit reset admission reads about this machine
        // (docs/codex-rate-limit-reset-contract.md §4, §6.1). The web disables its reset entry on
        // the same codexResetRefusal answer the create route refuses with, so it needs the same
        // inputs: the declared capabilities and the last heartbeat's lease owner and draining flag.
        capabilities: true,
        heartbeatLeaseOwner: true,
        heartbeatDraining: true,
        // Per-engine health, and any install the user started for one of them — both drive the
        // engine rows under each machine on Infrastructure. The accounts carry the names given
        // them here, not only the ones the runner reports, and leave out a Default removed from
        // Orbit (usedRunnerEngines).
        engines: true,
        accountNames: true,
        accountPauses: true,
        defaultRemoved: true,
        // The engine update warnings dismissed here, each until the next release (migration 0705).
        engineUpdateDismissals: true,
        // The sessions Fix with an agent started here, one per warning (migration 0760).
        attentionFixes: true,
        installStatus: true,
        installEngine: true,
        installCommand: true,
        installMessage: true,
        installMode: true,
        // The account-removal relay Infrastructure reads its outcome from: which engine's
        // store, which slot is going, and — when the machine refused — what it said.
        accountRemoveEngine: true,
        codexAccountRemoveAccount: true,
        codexAccountRemoveStatus: true,
        codexAccountRemoveMessage: true,
        codexAccountRemoveSessions: true,
        // Set as default for Claude Code (claude-account-swap.ts): which account, and where it stands.
        claudeAccountSwapAccount: true,
        claudeAccountSwapStatus: true,
        claudeAccountSwapMessage: true,
        claudeAccountSwapWaiting: true,
        claudeAccountSwapForeign: true,
        // Where this machine's Claude connection to Anthropic comes out (docs/claude-region-check-contract.md §6), read
        // with the capabilities above: only a runner that declares claude-region/v1 has a region to show.
        region: true,
        // Whose login each one on it is (providers/runner-logins.ts), before managedRunner and SHARED_RUNNER
        // so neither is overwritten by the narrower selects in RUNNER_LOGINS.
        ...RUNNER_LOGINS,
        // Whether this is the account's managed runner, which every client labels Orbit Cloud: said on
        // the row, so a client never has to wait for GET /managed-runner to name it.
        // With its own size, which its Max Concurrent ceiling is read from (managed-runner-concurrency.ts), and in a
        // team whose it is (managed-runners/team-machines.ts).
        managedRunner: {
          select: {
            id: true, sizeCpuMillis: true, sizeMemoryMiB: true, reservation: true, assignedToId: true,
            teamShared: true, seat: true, customName: true,
            assignedTo: { select: { user: { select: { id: true, name: true } } } },
          },
        },
        ...SHARED_RUNNER,
        logins: { select: MEMBER_LOGINS },
      },
    });
    // In a team: the reader's own Cloud Machine first, then the Team Cloud Machine, then the rest in their own order.
    const machineOrder = (row: (typeof rows)[number]) =>
      !row.managedRunner ? 0 : row.managedRunner.assignedToId === person ? 2 : row.managedRunner.teamShared ? 1 : 0;
    rows.sort((a, b) => machineOrder(b) - machineOrder(a));
    // On a team's runner, their own accounts alone (providers/runner-logins.ts).
    const runners = rows.map((row) => loginsFor(row, { ownerId, requestedById: person }));
    // A runner heartbeats every 30s; treat a missed window as offline so the UI
    // reflects dropouts without waiting for a background reaper.
    const now = Date.now();
    // How many slots each runner is currently using (active sessions + background holders + SubAgent slots),
    // queued sessions + prioritized hold reason, and active/queued integration jobs — three batched queries
    // in parallel (zero N+1 per runner).
    const [activeByRunner, queuedGatesByRunner, integrationJobsByRunner] = await Promise.all([
      runningSessionCounts(this.prisma, runners, now),
      queuedSessionGatesByRunner(this.prisma, runners, now, reader),
      runnerIntegrationJobCounts(this.prisma, reader, runners),
    ]);
    // Each runner's engines as Orbit uses them (usedRunnerEngines): named, paused, and without a
    // Default removed from Orbit. null (not []) for a runner that has never reported: "we don't know
    // yet" and "nothing is installed" are different answers, and only one of them is ours to make up.
    // Each account says how many sessions are at work on it, so that a client's "starts on" is the server's.
    const atWork = await activeSessionsOn(this.prisma, runners, new Date(now));
    const used = runners.map((runner) => engineHealthWithActiveSessions(usedRunnerEngines(runner), atWork.get(runner.id)));
    // The runner's local auth probe cannot see keys Orbit injects at session dispatch: when the owner
    // has any enabled key OpenCode can run on, clear the local no-key note and mark Orbit-key readiness
    // while keeping `auth` strictly about local `opencode auth` (draft fallback / picker semantics).
    const openCodeEntries = used.flatMap(
      (engines) => engines?.filter((entry) => entry.engine === 'opencode' && entry.installed && entry.auth !== 'yes') ?? [],
    );
    if (openCodeEntries.length && (await openCodeKeyRows(this.prisma, ownerId)).some(runsOnOpenCode)) {
      for (const entry of openCodeEntries) {
        delete entry.openCodeNoKey;
        entry.openCodeOrbitKeys = true;
      }
    }
    const updateTurns = await this.updateTurnsOf(reader, runners);
    const drainWaiting = await drainWaitingOf(this.prisma, reader, runners, now);
    // Fix with an agent: where a press would start its session on each runner, or why it can't, and the
    // agents already at work there (attention-fix.ts, the same answer the fix endpoint acts on).
    const agentFixes = await agentFixesOf(this.prisma, ownerId, viewer, rows, now);
    // The sessions a refused account removal named, by title, for the row that asked.
    const removalSessions = await accountRemoveSessionsOf(this.prisma, reader, runners);
    // The sessions a pending Set as default waits on, by title.
    const swapWaiting = await claudeAccountSwapWaitingOf(this.prisma, ownerId, runners);
    // Whether the account opts into beta releases, for `betaHeld` on self-managed runners alone
    // (docs/runner-beta-updates-design.md §2; Orbit Cloud is handled by the managed runner status).
    const ownerAcceptsBetas =
      this.releases && runners.some((r) => !r.managedRunner) && this.prisma.user?.findUnique
        ? acceptsBetaUpdates(
            (await this.prisma.user.findUnique({ where: { id: ownerId }, select: { preferences: true } }))?.preferences,
          )
        : false;
    const hasTeamShared = rows.some((row) => row.managedRunner?.teamShared && isTeams({ owner: row.owner }));
    const canEnsureOwnMachine =
      hasTeamShared
      && typeof this.prisma.managedRunner?.findFirst === 'function'
      && typeof this.prisma.account?.findUniqueOrThrow === 'function'
        ? await canEnsureOwnCloudMachine(this.prisma, ownerId, person, this.managedGate?.enabled ?? true)
        : false;
    const personalManagedNeedsTier =
      billingEnabled()
      && rows.some((row) => row.managedRunner && !row.managedRunner.teamShared && !isTeams({ owner: row.owner }) && row.managedRunner.sizeCpuMillis == null)
      && typeof this.prisma.account?.findUnique === 'function';
    const personalOwnerAccount = personalManagedNeedsTier
      ? await this.prisma.account.findUnique({ where: { id: ownerId }, select: { kind: true, ...BILLED } })
      : null;
    return runners.map(({
      availableCommands,
      availableSkills,
      runtimeDefaultModels,
      engines,
      accountNames,
      accountPauses,
      defaultRemoved,
      engineUpdateDismissals,
      attentionFixes,
      installStatus,
      installEngine,
      installCommand,
      installMessage,
      installMode,
      accountRemoveEngine,
      codexAccountRemoveAccount,
      codexAccountRemoveStatus,
      codexAccountRemoveMessage,
      codexAccountRemoveSessions: removalSessionIds,
      claudeAccountSwapAccount,
      claudeAccountSwapStatus,
      claudeAccountSwapMessage,
      claudeAccountSwapWaiting: _swapWaiting,
      claudeAccountSwapForeign,
      selfUpdate,
      presence,
      region,
      managedRunner,
      owner,
      addedTo,
      ownerId: _ownerId,
      logins,
      noLoginFor: _noLoginFor,
      ...r
    }, index) => {
      const managed = !!managedRunner;
      const activeSessions = activeByRunner.get(r.id) ?? 0;
      const { queuedSessions, queuedHoldReason } = resolveRunnerQueuedCapacity(
        { id: r.id, status: r.status, maxConcurrent: r.maxConcurrent, selfUpdate, managedRunner, presence },
        queuedGatesByRunner.get(r.id),
        activeSessions,
        now,
      );
      const integrationJobs = runnerIntegrationJobsView(
        { managed, maxConcurrent: r.maxConcurrent },
        integrationJobsByRunner.get(r.id),
      );
      const hasActiveWork = hasRunnerActiveWork({ activeSessions, queuedSessions, integrationJobs });
      const teamCloud = !!(managedRunner && isTeams({ owner }));
      return {
        ...r,
        ...(teamCloud && !managedRunner.customName ? { displayName: teamMachineDefaultName(managedRunner) } : {}),
        managed,
        // On a team's Cloud Machines: whether it is the shared Team Cloud Machine, whose seat machine it is (null for
        // the team's or nobody's), and on the Team Cloud Machine whether the member can still set up their own.
        ...(teamCloud
          ? {
              assignedTo: managedRunner.assignedTo?.user ?? null,
              teamShared: managedRunner.teamShared,
              ...(managedRunner.teamShared ? { canEnsureOwnMachine } : {}),
            }
          : {}),
        // The most Max Concurrent can be on this runner, so a client's stepper stops there: a managed runner's memory
        // ceiling, from its own size and the size its running instance was built at (managed-runner-concurrency.ts); null on a runner somebody runs themselves, or with
        // no profile loaded.
        maxConcurrentCeiling: managedRunner
          ? (managedConcurrencyCeiling(this.managedRuntime, {
              ...managedRunner,
              planTier: cloudMachineTierOf(
                teamCloud ? { kind: 'TEAM' } : personalOwnerAccount,
                managedRunner,
                new Date(now),
              ),
            })?.ceiling ?? null)
          : null,
        // When it was last present — a beat from either record of it, or heard over the link: what every client reads
        // "last seen", and offline, from.
        lastHeartbeatAt: runnerPresentAt({ lastHeartbeatAt: r.lastHeartbeatAt, presence }),
        // Without the part of a removed Default, as the engines are.
        planUsage: usedPlanUsage(r.planUsage, used[index]),
        // Never expose null or malformed JSON: clients can always index this as a provider map.
        runtimeDefaultModels: sanitizeRuntimeDefaultModels(runtimeDefaultModels),
        selfUpdate: sanitizeRunnerSelfUpdate(selfUpdate),
        // The effective verdict, never the stored one; null without the capability or a decided check.
        region: runnerRegionView({ region, capabilities: r.capabilities }, new Date(now)),
        engines: used[index],
        // { engine: latest } — each engine's update warning stays hidden while this equals its update.latest.
        engineUpdateDismissals: sanitizeEngineUpdateDismissals(engineUpdateDismissals),
        agentFix: agentFixes.get(r.id) ?? null,
        antigravity: antigravityState({ capabilities: r.capabilities, engines: used[index] }),
        install: installStateOf({
          installStatus,
          installEngine,
          installCommand,
          installMessage,
          installMode,
        }),
        // Nothing of another member's: theirs alone to follow.
        accountRemove: accountRemoveStateOf(
          logins?.some((login) => login.userId !== person
            && login.engine === (accountRemoveEngine ?? 'codex') && login.slot === codexAccountRemoveAccount)
            ? {}
            : {
              accountRemoveEngine,
              codexAccountRemoveAccount,
              codexAccountRemoveStatus,
              codexAccountRemoveMessage,
              codexAccountRemoveSessions: removalSessionIds,
              sessions: removalSessions.get(r.id),
            },
        ),
        // The logins members have on a team's runner, for its admins (docs/team-design.md §6.2).
        // The Team Cloud Machine uses only the team's keys, never member logins.
        ...(role && roleCovers(role, 'ADMIN') && isTeams({ owner })
          ? { memberLogins: managedRunner?.teamShared ? [] : memberLogins({ engines: rows[index].engines, logins }) }
          : {}),
        claudeAccountSwap: claudeAccountSwapStateOf(
          { claudeAccountSwapAccount, claudeAccountSwapStatus, claudeAccountSwapMessage, claudeAccountSwapForeign },
          swapWaiting.get(r.id),
        ),
        online: runnerIsOnline({ status: r.status, lastHeartbeatAt: r.lastHeartbeatAt, presence }, now),
        activeSessions,
        queuedSessions,
        queuedHoldReason,
        integrationJobs,
        hasActiveWork,
        // What its page says of private work there, where other members' agents run on the machine too; else null.
        sharedNotice: sharedRunnerNotice({ owner, addedTo }),
        // Only on a runner draining for its self-update: the viewer's turns the drain waits for.
        ...(updateTurns.has(r.id) ? { updateTurns: updateTurns.get(r.id) } : {}),
        // Only while it drains and something of the viewer's waits on it: the banner and attention item (D3).
        ...(drainWaiting.has(r.id) ? { drainWaiting: drainWaiting.get(r.id) } : {}),
        // Only on a self-managed runner held off a newer published beta release because Beta updates is off.
        ...(!managedRunner
          ? (() => {
              const held = this.releases?.betaHeldFor(r.id, {
                acceptBetaUpdates: ownerAcceptsBetas,
                runnerVersion: r.version ?? null,
              });
              return held ? { betaHeld: held } : {};
            })()
          : {}),
        // Surface the `/` autocomplete catalog under clean names (mirrors the heartbeat DTO).
        commands: (availableCommands ?? []) as unknown as SlashCommandInfo[],
        skills: (availableSkills ?? []) as unknown as SlashCommandInfo[],
      };
    });
  }

  /**
   * The turns each draining runner's Update card names (docs/runner-update-drain-design.md §3.5,
   * board 4), and the turns Update Now's confirm says it interrupts (board 3 ⑧): the viewer's RUNNING
   * sessions on it, longest-running first, with when the current run was claimed. Only runners whose
   * heartbeat says draining, or whose report has a release waiting (available, draining, postponed),
   * are asked about, so a runner that is not updating costs nothing. Another owner's turns are not named here, as in
   * queuedRunnerUpdate, nor a team's that the reader does not see; the card's count (turnsInFlight) still covers them.
   */
  private async updateTurnsOf(
    reader: WorkReader,
    runners: Array<{ id: string; selfUpdate: unknown; heartbeatDraining: boolean | null }>,
  ): Promise<Map<string, RunnerUpdateTurn[]>> {
    const draining = runners
      .filter((r) => r.heartbeatDraining === true || UPDATE_TURNS_PHASES.has(sanitizeRunnerSelfUpdate(r.selfUpdate)?.phase ?? ''))
      .map((r) => r.id);
    const turns = new Map<string, RunnerUpdateTurn[]>(draining.map((id) => [id, []]));
    if (draining.length === 0) return turns;
    const rows = await this.prisma.session.findMany({
      where: { AND: [seenWhere(reader, 'session'), turnStateFilter(['IN_FLIGHT'])], assignedRunnerId: { in: draining }, deletedAt: null },
      select: { id: true, title: true, assignedRunnerId: true, runClaimedAt: true, lastTurnAt: true },
      orderBy: [{ runClaimedAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    });
    for (const row of rows) {
      const startedAt = row.runClaimedAt ?? row.lastTurnAt;
      turns.get(row.assignedRunnerId!)?.push({
        id: row.id,
        title: row.title || null,
        startedAt: startedAt ? startedAt.toISOString() : null,
      });
    }
    return turns;
  }

  /**
   * Persist one owner's runner order. Invalid, foreign, duplicate, and stale ids
   * are ignored; owned runners omitted by a stale client retain their current
   * relative order at the end of the submitted list.
   */
  async reorderRunners(reader: WorkReader, ids: string[], member?: RunnerReader) {
    const { ownerId } = viewerFrom(reader);
    const current = await this.prisma.runner.findMany({
      where: { ownerId },
      orderBy: [
        { position: { sort: 'asc', nulls: 'last' } },
        { enrolledAt: 'asc' },
        { id: 'asc' },
      ],
      select: { id: true },
    });
    const ownedIds = new Set(current.map((runner) => runner.id));
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const id of ids) {
      if (!ownedIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
    for (const { id } of current) {
      if (seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }

    const ranked = ordered
      .map((id, position) => ({ id, position }))
      // Every concurrent reorder locks the same runner rows in the same order,
      // preventing opposite drag requests from deadlocking one another.
      .sort((left, right) =>
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      );
    if (ranked.length === 0) return this.listRunners(reader, member);
    // Retried whole, for the residual conflict the id ordering above cannot rule out: a heartbeat
    // writes these same rows. Safe to re-run because `ranked` is computed once, outside the
    // closure, so every attempt writes exactly the same positions to exactly the same rows.
    await withTransactionRetry(
      this.prisma,
      async (tx) => {
        for (const { id, position } of ranked) {
          await tx.runner.update({ where: { id }, data: { position } });
        }
      },
      loggedRetry(this.logger, 'runners.reorder'),
    );
    return this.listRunners(reader, member);
  }

  async createEnrollmentToken(ownerId: string, dto: CreateEnrollmentTokenDto, by: By = ownerId) {
    const raw = generateToken(24);
    const expiresAt = dto.ttlHours
      ? new Date(Date.now() + dto.ttlHours * 3600 * 1000)
      : null;
    const rec = await withTransactionRetry(this.prisma, async (tx) => {
      const made = await tx.enrollmentToken.create({
        data: { ownerId, tokenHash: sha256(raw), label: dto.label, expiresAt },
      });
      await recordForTeam(tx, ownerId, by, 'team.runner_token_created', { tokenId: made.id, name: made.label });
      return made;
    }, loggedRetry(this.logger, 'runners.createEnrollmentToken'));
    // The raw token is shown exactly once — only its hash is persisted.
    return { id: rec.id, token: raw, label: rec.label, expiresAt: rec.expiresAt };
  }

  listEnrollmentTokens(ownerId: string) {
    return this.prisma.enrollmentToken.findMany({
      where: { ownerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, label: true, expiresAt: true, usedAt: true, createdAt: true },
    });
  }

  /**
   * Details shown on the browser approval page for an `orbit register` session, read from
   * `readerIp` (visitorAddress of the page's own request).
   */
  async getDeviceEnrollment(ownerId: string, userCode: string, readerIp: string) {
    this.rateLimitDeviceLookup(ownerId);
    const s = await this.openDeviceEnrollment(ownerId, userCode);
    // Warn (don't block) if a runner with this name is already registered, so the
    // user knows approving re-issues its credential rather than adding a 2nd machine —
    // and when that runner was last heard from, so they can tell whether it is this one.
    const existing = await this.prisma.runner.findFirst({
      where: { ownerId, name: s.name, managedRunner: { is: null } },
      orderBy: { enrolledAt: 'desc' },
      select: { lastHeartbeatAt: true },
    });
    return {
      userCode: s.userCode,
      name: s.name,
      hostname: s.hostname,
      labels: s.labels,
      maxConcurrent: s.maxConcurrent,
      status: s.status,
      // Where `orbit register` ran, and whether this page is read from the same address. A link
      // someone else started and sent here shows a code that always matches; this is what tells.
      // Never for an internal address: behind a proxy TRUSTED_PROXIES does not name, every
      // request comes from the proxy's, a stranger's included.
      requesterIp: s.requesterIp,
      sameNetwork: !!s.requesterIp && s.requesterIp === readerIp && !isInternalAddress(s.requesterIp),
      nameConflict: !!existing,
      existingLastSeenAt: existing?.lastHeartbeatAt ?? null,
      // The runner an approval minted, for the page's way to it.
      runnerId: s.status === 'APPROVED' ? s.runnerId : null,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
    };
  }

  /**
   * Approve a device session: mint one Runner for the machine, then stash its
   * credential. Workspaces are registered separately, not here. The session is
   * claimed first, so an approval and a denial racing each other settle on one.
   *
   * Nothing here says the machine is there: only its own heartbeat does. A new runner is OFFLINE and
   * never heard from until then, and a re-registered one keeps what its last beat left, which reads
   * as it did a moment ago and ages out if no process comes back with the new credential.
   */
  async approveDeviceEnrollment(ownerId: string, userCode: string, actorId = ownerId) {
    this.rateLimitDeviceLookup(ownerId);
    const s = await this.openDeviceEnrollment(ownerId, userCode);
    const runnerName = s.name;
    if (s.status !== 'PENDING') return deviceDecidedAlready(s, 'APPROVED');

    // One Runner per machine. Re-registering reuses the same runner (reissuing its
    // credential) rather than duplicating, so the machine keeps its identity and
    // run history.
    const runnerToken = generateToken(32);
    // The directory `orbit register` ran in: what this registration says, when it says one
    // (docs/first-workspace-contract.md §1).
    const registerDir = s.workDir?.trim();
    const data = {
      hostname: s.hostname,
      labels: s.labels,
      maxConcurrent: s.maxConcurrent,
      version: s.version,
      tokenHash: sha256(runnerToken),
      ...(registerDir ? { registerDir } : {}),
    };
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      const now = new Date();
      if (billingEnabled()) await lockRegisteredRunnerAccount(tx, ownerId);
      // Never a managed runner: its identity and credential belong to its mapping, not to a name.
      const existing = await tx.runner.findFirst({
        where: { ownerId, name: runnerName, managedRunner: { is: null } },
        orderBy: { enrolledAt: 'desc' },
      });
      const recordLimit = billingEnabled() && !existing
        ? await checkRegisteredRunnerLimit(tx, ownerId, now)
        : false;
      const claimed = await tx.deviceEnrollment.updateMany({
        where: { id: s.id, status: 'PENDING', expiresAt: { gt: now } },
        data: { status: 'APPROVED', approvedById: actorId, accountId: ownerId, approvedAt: now },
      });
      if (claimed.count !== 1) return { kind: 'decided' as const };
      const registered = existing
        ? await tx.runner.update({ where: { id: existing.id }, data })
        : await tx.runner.create({ data: { ...data, name: runnerName, ownerId } });
      if (recordLimit) await recordRegisteredRunnerLimit(tx, ownerId, registered.id);
      await tx.deviceEnrollment.update({
        where: { id: s.id },
        data: { runnerId: registered.id, runnerToken },
      });
      await recordForTeam(tx, ownerId, actorId, 'team.runner_registered', {
        runnerId: registered.id, name: registered.displayName || registered.name, replaced: !!existing,
      });
      return { kind: 'registered' as const, runner: registered, replaced: !!existing };
    }, loggedRetry(this.logger, 'runners.approveDeviceEnrollment'));
    if (outcome.kind === 'decided') {
      return deviceDecidedAlready(await this.openDeviceEnrollment(ownerId, userCode), 'APPROVED');
    }
    return { ok: true, name: runnerName, replaced: outcome.replaced, runnerId: outcome.runner.id };
  }

  /**
   * Deny a device session: its CLI is told so on its next poll and stops, and nothing is minted.
   * Denying one already denied is answered as it stands, as approving is.
   */
  async denyDeviceEnrollment(ownerId: string, userCode: string, actorId = ownerId) {
    this.rateLimitDeviceLookup(ownerId);
    const s = await this.openDeviceEnrollment(ownerId, userCode);
    if (s.status !== 'PENDING') return deviceDecidedAlready(s, 'DENIED');
    const now = new Date();
    const denied = await this.prisma.deviceEnrollment.updateMany({
      where: { id: s.id, status: 'PENDING', expiresAt: { gt: now } },
      data: { status: 'DENIED', approvedById: actorId, accountId: ownerId, approvedAt: now },
    });
    if (denied.count === 1) return { ok: true, name: s.name };
    return deviceDecidedAlready(await this.openDeviceEnrollment(ownerId, userCode), 'DENIED');
  }

  /** A device session `ownerId` may see and decide, or 404 — gone, past its ten minutes, or decided by another account. */
  private async openDeviceEnrollment(ownerId: string, userCode: string) {
    const s = await this.prisma.deviceEnrollment.findUnique({ where: { userCode } });
    if (!s || s.expiresAt < new Date() || decidedByAnother(s, ownerId)) {
      throw new NotFoundException('enrollment request not found or expired');
    }
    return s;
  }

  async updateRunner(ownerId: string, id: string, dto: UpdateRunnerDto, by: By = ownerId) {
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: {
        id: true,
        name: true,
        displayName: true,
        maxConcurrent: true,
        minFreeDiskMb: true,
        owner: { select: { kind: true } },
        managedRunner: {
          select: {
            id: true,
            seat: true,
            teamShared: true,
            customName: true,
            assignedTo: { select: { user: { select: { name: true } } } },
          },
        },
      },
    });
    if (!runner) throw new NotFoundException('runner not found');
    const data = runnerSettingsData(dto);
    const teamMachine = runner.managedRunner && runner.owner?.kind === 'TEAM' ? runner.managedRunner : null;
    let nextCustomName: boolean | undefined;
    if (dto.displayName !== undefined && teamMachine) {
      if (data.displayName !== null && data.displayName !== undefined) {
        nextCustomName = true;
      } else {
        nextCustomName = false;
        data.displayName = teamMachineDefaultName(teamMachine);
      }
    }
    // Cap managed concurrency at the ceiling of this runner's own memory and tell the owner when it was lowered.
    let notice: string | undefined;
    if (dto.maxConcurrent !== undefined) {
      const clamped = clampedManagedConcurrency(
        dto.maxConcurrent,
        await managedRunnerConcurrencyCeiling(this.prisma, this.managedRuntime, id),
      );
      data.maxConcurrent = clamped.maxConcurrent;
      notice = clamped.notice;
    }
    // Never echo back tokenHash.
    const updated = await withTransactionRetry(this.prisma, async (tx) => {
      // managed_runner before runner (common/lock-order.ts).
      if (teamMachine && nextCustomName !== undefined) {
        await tx.managedRunner.update({ where: { id: teamMachine.id }, data: { customName: nextCustomName } });
      }
      const written = await tx.runner.update({
        where: { id },
        data,
        select: {
          id: true,
          name: true,
          displayName: true,
          maxConcurrent: true,
          minFreeDiskMb: true,
        },
      });
      const fields = changedFields(dto, { displayName: 'name', maxConcurrent: 'max concurrent', minFreeDiskMb: 'free disk floor' }, runner);
      if (fields.length > 0) {
        await recordForTeam(tx, ownerId, by, 'team.runner_updated', { runnerId: id, name: written.displayName || written.name, fields });
      }
      return written;
    }, loggedRetry(this.logger, 'runners.updateRunner'));
    return notice ? { ...updated, notice } : updated;
  }

  /** Assigns a team's Cloud Machine to a member who has none, or to nobody. */
  async assignMachine(ownerId: string, actorId: string, id: string, userId: string | null) {
    const { assignedTo, wake } = await assignMachine(this.prisma, this.logger, ownerId, actorId, id, userId);
    for (const runnerId of wake) this.realtime?.notifyRunnerWake(runnerId);
    return { id, assignedTo };
  }

  /**
   * Reissue a runner's long-lived credential. The old token stops authenticating
   * immediately (only the new hash is kept), so the runner will 401 until its
   * config.json runnerToken is updated and it is restarted. The raw token is
   * returned exactly once — same one-shot contract as enrollment.
   */
  /**
   * Ask this runner to start a browser-less sign-in for one engine. The next heartbeat picks it
   * up; the runner reports back what the user has to do (a URL to approve, plus a one-time code
   * for codex's device flow), then whether it ended up signed in.
   *
   * Starting over is always allowed: the runner's relay kills a previous CLI when it starts a
   * new one for the same account, and a user staring at a stuck card needs a way out that isn't
   * waiting ten minutes. One relay at a time per runner, so asking for codex while claude's is in
   * flight replaces it; whatever the replaced one still reports names its attempt, and is dropped.
   *
   * Codex may be told which account to sign in: one the runner has (`account`, 'default' or a
   * slot id), or a new one it adds under `accountName`. Naming neither signs in the runner's own
   * login, exactly as before accounts.
   *
   * Antigravity signs in a Google account, which only a runner that relays that sign-in can do: any
   * other is refused here, in words the person who pressed the button can act on, rather than left
   * to fail on the machine.
   *
   * Kimi may be told which of its two sites to sign in on (`region`: kimi.com or kimi.ai, whose
   * accounts are separate). Naming none is the bare `kimi login` it always was, which goes wherever
   * the CLI decides; a runner too old to choose is refused at the heartbeat that would hand it over.
   * Kimi keeps accounts too, so a site can come with an account or a new one's name: the start hands
   * both over, and the new account signs in on that site.
   *
   * Cursor CLI is signed in only on a runner that declares cursor-account-login/v1, Default's account
   * included, and any other is refused here as Antigravity's is: an older runner would sign Claude Code
   * in for an engine it does not know. The heartbeat asks the polling process again.
   *
   * On a team's runner it is the member's own sign-in, to an account of theirs (teamSignIn), and only they see it, paste
   * its code and cancel it.
   */
  async startLogin(ownerId: string, id: string, dto: StartLoginDto = {}, actorId = ownerId): Promise<RunnerLoginState> {
    const engine: LoginEngine = dto.engine ?? 'claude';
    const accountName = dto.accountName?.trim();
    if (dto.account != null && dto.accountName != null) {
      throw new BadRequestException('Sign in an account the runner has or a new one, not both');
    }
    if ((dto.account != null || dto.accountName != null) && !engineKeepsAccounts(engine)) {
      throw new BadRequestException('Only an engine that keeps a login per directory signs in more than one account');
    }
    // A blank name must not read as "no account": that is the runner's own login, and signing a
    // second account in there would replace it.
    if (dto.accountName != null && !accountName) {
      throw new BadRequestException('A new account needs a name');
    }
    if (dto.region != null && engine !== 'kimi') {
      throw new BadRequestException('Only Kimi Code signs in on a site of your choosing');
    }
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, include: WHOSE_LOGINS });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.managedRunner?.teamShared) {
      throw new ConflictException({
        code: TEAM_CLOUD_MACHINE_NO_SIGN_IN,
        message: "The Team Cloud Machine uses only the team's keys. Sign in with your own account on your own Cloud Machine.",
      });
    }
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only sign in while connected');
    }
    const team = isTeams(runner);
    // Grok keeps one login on a machine. A team's runner from before no-machine-login/v1 may start another member's session on it.
    if (engine === 'grok' && (!runner.capabilitiesReportedAt || !runner.capabilities.includes('provider:grok')
      || (team && !runner.capabilities.includes(NO_MACHINE_LOGIN_V1)))) {
      throw new BadRequestException('Update this runner to sign in to Grok Build');
    }
    const to = team
      ? await teamSignIn(this.prisma, runner, actorId, engine, { account: dto.account, accountName })
      : { account: dto.account, accountName };
    const signsInCursor = !!runner.capabilitiesReportedAt && !!runner.capabilities?.includes(CURSOR_ACCOUNT_LOGIN_V1);
    const namesAccount = to.accountName != null || (to.account != null && to.account !== 'default');
    const refusal = engine === 'antigravity'
      ? antigravityGoogleLoginRefusal(runner)
      : engine === 'cursor' && !signsInCursor
        ? (namesAccount ? accountLoginTooOld('cursor') : CURSOR_LOGIN_TOO_OLD)
        : null;
    if (refusal) throw new BadRequestException(refusal);
    // One too old for accounts would sign Default in instead, which runs nobody's work on a team's runner.
    if (team && engineKeepsAccounts(engine) && !runner.capabilities.includes(`${engine}-account-login/v1`)) {
      throw new BadRequestException(accountLoginTooOld(engine));
    }
    // Claude's sign-in talks to Anthropic, so it is not started on a runner whose Claude connection to Anthropic is in
    // a region Anthropic does not offer Claude in (docs/claude-region-check-contract.md §12): no login request is
    // recorded for its heartbeat to carry, and the refusal is board 04's sentence under the code. The runner refuses
    // `claude auth login` in the same words while its own verdict is blocked. One that does not declare
    // claude-region/v1 is never refused (⑤).
    const regionBlocked = engine === 'claude' ? blockedRunnerRegion(runner, new Date()) : null;
    if (regionBlocked) {
      throw new ConflictException({
        code: CLAUDE_REGION_UNSUPPORTED,
        message: claudeRegionSignInRefusal(regionMachineName(runner), regionBlocked.name),
        runnerId: id,
      });
    }
    const r = await this.changingEngine(ownerId, id, actorId, { engine, action: 'SIGN_IN', account: to.account ?? null }, async (db) => {
      if (team) await this.assertRelayFree(db, id, actorId, 'SIGN_IN');
      return db.runner.update({
        where: { id },
        data: {
          loginStatus: 'pending',
          loginEngine: engine,
          loginAccount: to.account ?? null,
          loginAccountName: to.accountName ?? null,
          loginRegion: dto.region ?? null,
          loginUrl: null,
          loginUserCode: null,
          loginCode: null,
          loginMessage: null,
          loginExpiresAt: null,
          loginReason: null,
          loginBrowser: null,
          loginAt: new Date(),
          ...(team ? { loginById: actorId } : {}),
        },
      });
    });
    // A code still held for the sign-in this replaces belongs to nobody now.
    loginCodeRelay.drop(id);
    // The runner picks the start up on its next heartbeat; have that be now rather than up to half a
    // minute from now, with the person who pressed the button watching a spinner.
    this.realtime?.notifyRunnerWake(id);
    return loginStateOf(r);
  }

  /**
   * Hand the runner the authorization code the user pasted. Stored for the next heartbeat to
   * deliver, then cleared — it is single-use, and useless without the PKCE verifier that never
   * leaves the runner process.
   *
   * Only the paste-back flow ever reaches here: codex's device flow sits in `awaiting_approval`,
   * where the code goes to the browser, not through us.
   *
   * Antigravity's code is not stored at all: it is held in this process's memory for the sign-in it
   * was pasted for, until the next heartbeat hands it over (login-code-relay.ts).
   */
  async submitLoginCode(ownerId: string, id: string, code: string, actorId = ownerId): Promise<RunnerLoginState> {
    const { runner } = await this.signInOf(ownerId, id, actorId);
    if (runner.loginStatus !== 'awaiting_code') {
      throw new BadRequestException('This runner is not waiting for a sign-in code');
    }
    const trimmed = code?.trim();
    if (!trimmed) throw new BadRequestException('Code is empty');
    const inMemory = runner.loginEngine === 'antigravity';
    const r = await this.prisma.runner.update({
      where: { id },
      data: inMemory ? { loginMessage: null } : { loginCode: trimmed, loginMessage: null },
    });
    if (inMemory && runner.loginAt) {
      loginCodeRelay.hold(id, runner.loginAt.toISOString(), trimmed, runner.loginAt.getTime() + LOGIN_RELAY_TIMEOUT_MS);
    }
    this.realtime?.notifyRunnerWake(id);
    return loginStateOf(r);
  }

  /**
   * A change to an engine or its accounts on a runner (docs/team-design.md §8): in a team, `write` and its audit entry in
   * one transaction, and nothing recorded of a write that matched no row.
   */
  private async changingEngine<T>(
    ownerId: string, id: string, by: By, said: { engine: string; action: string; account?: string | null },
    write: (db: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (by === ownerId) return write(this.prisma);
    return withTransactionRetry(this.prisma, async (tx) => {
      const written = await write(tx);
      if (written === 0 || (written as { count?: number }).count === 0) return written;
      await recordForTeam(tx, ownerId, by, 'team.runner_engine_changed', async () => {
        const runner = await tx.runner.findUnique({ where: { id }, select: { name: true, displayName: true } });
        return { runnerId: id, name: runner?.displayName || runner?.name, ...said };
      });
      return written;
    }, loggedRetry(this.logger, 'runners.changingEngine'));
  }

  /**
   * The runner with the sign-in on it as this person may see it: on a team's runner that is its starter's alone, and to
   * everybody else there is none.
   */
  private async signInOf(ownerId: string, id: string, actorId: string) {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, include: WHOSE_LOGINS });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.managedRunner?.teamShared) {
      throw new ConflictException({
        code: TEAM_CLOUD_MACHINE_NO_SIGN_IN,
        message: "The Team Cloud Machine uses only the team's keys. Sign in with your own account on your own Cloud Machine.",
      });
    }
    const theirs = !isTeams(runner) || runner.loginById === actorId;
    return { theirs, runner: theirs ? runner : { ...runner, ...NO_SIGN_IN } };
  }

  /**
   * A runner carries one sign-in, and one removal or sign-out, at a time. On a team's runner another member's is not
   * replaced while it is under way: 409 until it has ended or timed out. Takes the runner's row, so that of two asked for
   * at once one starts.
   */
  private async assertRelayFree(tx: Prisma.TransactionClient, id: string, actorId: string, relay: 'SIGN_IN' | 'REMOVAL'): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM "runner" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
    const runner = await tx.runner.findUniqueOrThrow({ where: { id }, include: WHOSE_LOGINS });
    const within = (at: Date | null, ms: number) => !!at && Date.now() - at.getTime() <= ms;
    if (relay === 'SIGN_IN') {
      if (runner.loginById === actorId || !SIGN_IN_UNDER_WAY.has(runner.loginStatus ?? '')) return;
      if (!within(runner.loginAt, loginRelayTimeoutMs(runner.loginEngine))) return;
      throw new ConflictException({ code: RUNNER_RELAY_BUSY, message: 'Another member is signing in on this runner. Try again when they are done.' });
    }
    if (runner.codexAccountRemoveStatus !== 'pending') return;
    const named = runner.logins.find((login) => login.engine === runner.accountRemoveEngine && login.slot === runner.codexAccountRemoveAccount);
    if (!named || named.userId === actorId) return;
    if (runner.codexAccountRemoveSessions.length === 0 && !within(runner.codexAccountRemoveAt, LOGIN_RELAY_TIMEOUT_MS)) return;
    throw new ConflictException({ code: RUNNER_RELAY_BUSY, message: 'This runner is still signing another account out. Try again in a few minutes.' });
  }

  /** Current relay state for the card to poll. */
  async getLoginState(ownerId: string, id: string, actorId = ownerId): Promise<RunnerLoginState> {
    return loginStateOf((await this.signInOf(ownerId, id, actorId)).runner);
  }

  /**
   * Abandon an in-flight relay so the card can be dismissed without waiting for the timeout.
   *
   * An Antigravity sign-in is stopped on the machine as well: a runner signing a new Google account
   * in sets the one it had aside, and puts it back only when that attempt ends — left to its timeout,
   * the machine would read as signed out for ten minutes. So the row keeps that attempt as
   * `cancelling` until the next heartbeat hands the runner a `cancel` for it (drainLoginRequest).
   * Every reader sees nothing in flight from here on (loginStateOf).
   */
  async cancelLogin(ownerId: string, id: string, actorId = ownerId): Promise<RunnerLoginState> {
    const { theirs, runner } = await this.signInOf(ownerId, id, actorId);
    if (!theirs) return loginStateOf(runner);
    const stopOnRunner = antigravitySignInUnderWay(runner);
    const r = await this.prisma.runner.update({
      where: { id },
      data: {
        loginStatus: stopOnRunner ? 'cancelling' : null,
        loginEngine: stopOnRunner ? runner.loginEngine : null,
        loginAccount: null,
        loginAccountName: null,
        loginRegion: null,
        loginUrl: null,
        loginUserCode: null,
        loginCode: null,
        loginMessage: null,
        loginExpiresAt: null,
        loginReason: null,
        loginBrowser: null,
        loginAt: stopOnRunner ? runner.loginAt : null,
      },
    });
    loginCodeRelay.drop(id);
    if (stopOnRunner) this.realtime?.notifyRunnerWake(id);
    return loginStateOf(r);
  }

  /**
   * Ask this runner to remove one account slot of `engine`: the slot's own directory with everything
   * the CLI keeps in it — a CODEX_HOME, a CLAUDE_CONFIG_DIR — and the record beside it. The runner
   * is woken to heartbeat at once, picks it up there and reports what happened.
   *
   * `default` never reaches the runner: it is the directory the machine's own environment selects,
   * and the one the CLI typed in a terminal shares, so there is nothing to remove there without taking
   * the user's own login with it. It is removed from Orbit instead (removeDefault).
   *
   * A runner that has not declared that engine's account-removal capability is refused in words the
   * person who pressed the button can act on — the alternative is a request that sits pending until
   * the relay's timeout and then fails with nothing useful in it.
   *
   * Removing an account the runner no longer reports is allowed and ends the same way: the runner
   * finds nothing left to remove and reports done. A workspace that had selected the slot keeps
   * pointing at it and reads as "not on this runner" — nothing here rewrites one.
   */
  async removeAccount(
    ownerId: string,
    id: string,
    engine: LoginEngine,
    account: string,
    actorId = ownerId,
  ): Promise<RunnerAccountRemoveState> {
    if (!engineKeepsAccounts(engine)) {
      throw new BadRequestException(`Only an engine that keeps accounts can remove one`);
    }
    if (!ACCOUNT_ID_PATTERN.test(account ?? '')) {
      throw new BadRequestException('Unknown account');
    }
    await assertTheirLogin(this.prisma, ownerId, id, actorId, engine, account);
    if (account === 'default') return this.removeDefault(ownerId, id, engine, actorId);
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    const capability = ACCOUNT_REMOVE_CAPABILITIES[engine];
    if (!runner.capabilitiesReportedAt || !(runner.capabilities ?? []).includes(capability)) {
      throw new BadRequestException(ACCOUNT_REMOVE_TOO_OLD[engine]);
    }
    const r = await this.changingEngine(ownerId, id, actorId, { engine, action: 'REMOVE', account }, async (db) => {
      if (actorId !== ownerId) await this.assertRelayFree(db, id, actorId, 'REMOVAL');
      return db.runner.update({
        where: { id },
        data: {
          accountRemoveEngine: engine,
          codexAccountRemoveAccount: account,
          codexAccountRemoveStatus: 'pending',
          codexAccountRemoveMessage: null,
          codexAccountRemoveSessions: [],
          codexAccountRemoveAt: new Date(),
          accountRemoveAction: null,
          accountRemoveForce: false,
        },
      });
    });
    // Delivered on the runner's next heartbeat; have that be now, as for a sign-in.
    this.realtime?.notifyRunnerWake(id);
    return accountRemoveStateOf(r);
  }

  /**
   * Ask this runner to sign `engine`'s Default out (docs/default-sign-out-design.md): the runner
   * deletes Default's login credential and nothing else, so the account stays and reads Signed out
   * until someone signs in again. Not a removal: `runner.default_removed` is not touched.
   *
   * The removal's relay carries it — the same columns, so one request per runner as today, with
   * `account_remove_action` 'sign-out' — and the runner is woken to take it on its heartbeat. A
   * runner refuses while sessions are running on Default and names them (the page lists them);
   * `force` is the retry the person confirmed after that, which signs out anyway.
   *
   * Refused, in words the person who pressed it can act on: an engine Orbit does not sign in; a
   * runner that has not declared the engine's capability (defaultSignOutCapability), which would read
   * the request as a removal of Default and refuse it; and a runner that is offline, which nothing
   * would answer.
   */
  async signOutDefault(
    ownerId: string,
    id: string,
    engine: LoginEngine,
    force: boolean,
    actorId = ownerId,
  ): Promise<RunnerAccountRemoveState> {
    if (!isLoginEngine(engine)) {
      throw new BadRequestException('Only an engine that keeps accounts has a Default to sign out of');
    }
    await assertTheirLogin(this.prisma, ownerId, id, actorId, engine, 'default');
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: { name: true, displayName: true, status: true, capabilities: true, capabilitiesReportedAt: true, ...RUNNER_BEATS },
    });
    if (!runner) throw new NotFoundException('runner not found');
    const machine = runner.displayName?.trim() || runner.name;
    const capabilities = runner.capabilitiesReportedAt ? (runner.capabilities ?? []) : [];
    if (!capabilities.includes(defaultSignOutCapability(engine))) {
      throw new BadRequestException(
        `The runner on ${machine} is too old to sign ${ENGINE_LABELS[engine]} out. Update the runner on ${machine}, then try again.`,
      );
    }
    if (!runnerIsOnline(runner)) {
      throw new BadRequestException(`${machine} is offline. Sign out once it is back.`);
    }
    const r = await this.changingEngine(ownerId, id, actorId, { engine, action: 'SIGN_OUT', account: 'default' }, async (db) => {
      if (actorId !== ownerId) await this.assertRelayFree(db, id, actorId, 'REMOVAL');
      return db.runner.update({
        where: { id },
        data: {
          accountRemoveEngine: engine,
          codexAccountRemoveAccount: 'default',
          codexAccountRemoveStatus: 'pending',
          codexAccountRemoveMessage: null,
          codexAccountRemoveSessions: [],
          codexAccountRemoveAt: new Date(),
          accountRemoveAction: 'sign-out',
          accountRemoveForce: force,
        },
      });
    });
    // Delivered on the runner's next heartbeat; have that be now, as for a removal.
    this.realtime?.notifyRunnerWake(id);
    return accountRemoveStateOf(r);
  }

  /**
   * Make an added Claude Code account the Default on this runner (docs/claude-default-swap-contract.md §5): the runner
   * swaps that account's login with the one in ~/.claude, so Orbit and a terminal `claude` there both use it. Recorded
   * on the runner's row as `pending`, woken to heartbeat at once, and handed over there until the runner reports `done`
   * or `failed`; RunnerApiController.applyClaudeAccountSwapResult applies the outcome. Sessions are never a reason to
   * refuse: the swap waits for turns in progress to end, and each session follows its account.
   *
   * Refused: an engine other than Claude Code; `default` itself, and an account this runner does not report; a runner
   * that cannot swap logins (no claude-account-swap/v1, or no claude-account-move/v1 to carry conversations), in words
   * the owner can act on; and a second ask while one is still pending, which the runner may be in the middle of. And a
   * team's runner, where Default is nobody's and no member's login becomes the team's.
   */
  async setDefaultAccount(
    ownerId: string,
    id: string,
    engine: LoginEngine,
    account: string,
  ): Promise<RunnerClaudeAccountSwapState> {
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: { engines: true, capabilities: true, capabilitiesReportedAt: true, claudeAccountSwapStatus: true, owner: WHOSE_LOGINS.owner },
    });
    if (!runner) throw new NotFoundException('runner not found');
    if (isTeams(runner)) {
      throw new ConflictException("Every login on a team's runner is one member's, so none can be made the Default there");
    }
    if (engine !== 'claude') throw new BadRequestException('Only a Claude Code account can be made the Default');
    if (account === 'default') throw new BadRequestException('This account is already the Default');
    if (!ACCOUNT_ID_PATTERN.test(account ?? '')) throw new BadRequestException('Unknown account');
    const capabilities = runner.capabilitiesReportedAt ? (runner.capabilities ?? []) : [];
    if (!capabilities.includes(CLAUDE_ACCOUNT_SWAP_V1) || !capabilities.includes(CLAUDE_ACCOUNT_MOVE_V1)) {
      throw new BadRequestException(CLAUDE_ACCOUNT_SWAP_TOO_OLD);
    }
    const reported = sanitizeRunnerEngines(runner.engines)
      ?.find((entry) => entry.engine === 'claude')
      ?.accounts?.some((entry) => entry.id === account);
    if (!reported) throw new NotFoundException('That account is not one this runner reports');
    // Fenced on nothing pending, in the statement itself, so two asks at once start one swap.
    const { count } = await this.prisma.runner.updateMany({
      where: { id, ownerId, OR: [{ claudeAccountSwapStatus: null }, { claudeAccountSwapStatus: { not: 'pending' } }] },
      data: {
        claudeAccountSwapAccount: account,
        claudeAccountSwapStatus: 'pending',
        claudeAccountSwapMessage: null,
        claudeAccountSwapWaiting: [],
        claudeAccountSwapForeign: Prisma.DbNull,
        claudeAccountSwapAt: new Date(),
      },
    });
    if (count === 0) throw new ConflictException(CLAUDE_ACCOUNT_SWAP_BUSY);
    // Delivered on the runner's next heartbeat; have that be now, as for a removal.
    this.realtime?.notifyRunnerWake(id);
    return claudeAccountSwapStateOf({ claudeAccountSwapAccount: account, claudeAccountSwapStatus: 'pending' });
  }

  /**
   * Dismiss a Set as default that failed: the runner's swap state goes back to none, so the failure
   * the page shows under that account goes away on every client. Only a `failed` swap of that account
   * is cleared, in the statement itself; a pending or done one, or one for another account, is left as
   * it is. Orbit's own record, so the runner need not be online and is not woken.
   */
  async dismissSetDefaultFailure(ownerId: string, id: string, engine: LoginEngine, account: string): Promise<{ ok: true }> {
    // The runner first, as setDefaultAccount does (1b1c7a8e71): another account's runner is not found, whatever the
    // engine named, and nothing is written.
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, select: { id: true } });
    if (!runner) throw new NotFoundException('runner not found');
    if (engine !== 'claude') throw new BadRequestException('Only a Claude Code account can be made the Default');
    await this.prisma.runner.updateMany({
      where: { id, ownerId, claudeAccountSwapStatus: 'failed', claudeAccountSwapAccount: account },
      data: { claudeAccountSwapStatus: null, claudeAccountSwapMessage: null },
    });
    return { ok: true };
  }

  /**
   * Remove this runner's Default of `engine` from Orbit. The machine keeps it and its sign-in, and the
   * CLI in a terminal there keeps working on it; Orbit stops listing and using it. Orbit's own record,
   * kept in `runner.default_removed`, so the runner takes no part: no relay row, no wake, no
   * capability to declare, and it can be offline. The answer is the removal done, at once.
   *
   * Only while the runner reports another account of that engine: Default is otherwise the one
   * account Orbit has there, and is refused in words that say what to do first. The engine goes into
   * the list in the statement itself, once however often it is asked, so two removals at once cannot
   * lose either.
   */
  private async removeDefault(ownerId: string, id: string, engine: LoginEngine, by: By): Promise<RunnerAccountRemoveState> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, select: { engines: true } });
    if (!runner) throw new NotFoundException('runner not found');
    const another = sanitizeRunnerEngines(runner.engines)
      ?.find((entry) => entry.engine === engine)
      ?.accounts?.some((entry) => entry.id !== 'default');
    if (!another) {
      throw new BadRequestException(`Add another ${ENGINE_LABELS[engine]} account to this machine before removing Default.`);
    }
    const written = await this.changingEngine(ownerId, id, by, { engine, action: 'REMOVE_DEFAULT', account: 'default' }, (db) => db.$executeRaw`
      UPDATE "runner"
         SET "default_removed" = CASE
               WHEN ${engine}::text = ANY("default_removed") THEN "default_removed"
               ELSE array_append("default_removed", ${engine}::text)
             END
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid`);
    if (written === 0) throw new NotFoundException('runner not found');
    return { engine, account: 'default', status: 'done', message: null };
  }

  /**
   * Bring this runner's Default of `engine` back into Orbit, after removeAccount removed it: the
   * engine comes out of `runner.default_removed` in one statement. Orbit's own record, so the runner
   * need not be online, and bringing back a Default that is not removed is the same state, not an
   * error.
   */
  async restoreDefault(ownerId: string, id: string, engine: LoginEngine, by: By = ownerId): Promise<{ ok: true }> {
    if (!engineKeepsAccounts(engine)) {
      throw new BadRequestException(`Only an engine that keeps accounts has a Default to bring back`);
    }
    const written = await this.changingEngine(ownerId, id, by, { engine, action: 'RESTORE', account: 'default' }, (db) => db.$executeRaw`
      UPDATE "runner"
         SET "default_removed" = array_remove("default_removed", ${engine}::text)
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid`);
    if (written === 0) throw new NotFoundException('runner not found');
    return { ok: true };
  }

  /**
   * Dismiss this runner's update warning for `engine` until its next release: the engine's current
   * `update.latest`, as the runner last reported it, goes into its key of
   * `runner.engine_update_dismissals` in one statement. Clients hide the warning while that equals
   * the engine's `update.latest`, so a newer release brings it back by itself. Orbit's own record:
   * the runner need not be online and is not woken, and Orbit keeps retrying the update on it.
   * Refused when no release is known to dismiss against.
   */
  async dismissEngineUpdateWarning(
    ownerId: string,
    id: string,
    engine: ReportedEngine,
  ): Promise<{ engine: ReportedEngine; latest: string }> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, select: { engines: true } });
    if (!runner) throw new NotFoundException('runner not found');
    const latest = sanitizeRunnerEngines(runner.engines)?.find((entry) => entry.engine === engine)?.update?.latest;
    if (!latest) throw new BadRequestException('This engine reports no newer release to dismiss its warning until');
    const written = await this.prisma.$executeRaw`
      UPDATE "runner"
         SET "engine_update_dismissals" =
               COALESCE("engine_update_dismissals", '{}'::jsonb) || jsonb_build_object(${engine}::text, ${latest}::text)
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid`;
    if (written === 0) throw new NotFoundException('runner not found');
    return { engine, latest };
  }

  /**
   * Rename one account a runner reports — Default included, which the machine itself never names.
   *
   * Only a label, and Orbit's own: kept in `runner.account_names` and laid over the report wherever
   * an account is named (namedRunnerEngines), so nothing on the machine changes, the runner need not
   * be online, and no runner has to be new enough to understand it. The name goes into its one key in
   * the statement itself, so two accounts renamed at once cannot lose either name. A name equal to the
   * one the account carries anyway — what the runner reports for it, or "Default" — removes the key
   * instead: that is how Default goes back to being Default. Returns the account as the runner list
   * now shows it.
   */
  async renameAccount(
    ownerId: string,
    id: string,
    engine: LoginEngine,
    account: string,
    name: string,
    actorId = ownerId,
  ): Promise<RunnerEngineAccount> {
    if (!engineKeepsAccounts(engine)) {
      throw new BadRequestException(`Only an engine that keeps accounts can rename one`);
    }
    if (!ACCOUNT_ID_PATTERN.test(account ?? '')) {
      throw new BadRequestException('Unknown account');
    }
    const trimmed = (name ?? '').trim();
    if (!trimmed) throw new BadRequestException('An account needs a name');
    await assertTheirLogin(this.prisma, ownerId, id, actorId, engine, account);
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, select: { engines: true, accountNames: true } });
    if (!runner) throw new NotFoundException('runner not found');
    const reported = sanitizeRunnerEngines(runner.engines)
      ?.find((entry) => entry.engine === engine)
      ?.accounts?.find((entry) => entry.id === account);
    if (!reported) throw new NotFoundException('That account is not one this runner reports');
    // A former Default carries no name of its slot's: the runner's name for that slot belongs to the
    // account now in ~/.claude, so any name the owner gives it is kept as theirs.
    const formerDefault = engine === 'claude' && sanitizeFormerDefaults(runner.accountNames).has(account);
    const own = formerDefault ? '' : (reported.name || (account === 'default' ? 'Default' : ''));
    const alias = trimmed === own ? null : trimmed;
    const written = await this.changingEngine(ownerId, id, actorId, { engine, action: 'RENAME', account }, (db) => db.$executeRaw`
      UPDATE "runner"
         SET "account_names" = CASE
               WHEN ${alias}::text IS NULL
                 THEN COALESCE("account_names", '{}'::jsonb) #- ARRAY[${engine}::text, ${account}::text]
               ELSE jsonb_set(
                      COALESCE("account_names", '{}'::jsonb),
                      ARRAY[${engine}::text],
                      COALESCE("account_names" -> ${engine}::text, '{}'::jsonb)
                        || jsonb_build_object(${account}::text, ${alias}::text))
             END
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid`);
    if (written === 0) throw new NotFoundException('runner not found');
    return alias ? { ...reported, name: alias } : reported;
  }

  async pauseAccount(
    ownerId: string, id: string, engine: LoginEngine, account: string, durationMinutes: number | null,
    actorId = ownerId,
  ): Promise<RunnerEngineAccount> {
    if (!engineKeepsAccounts(engine) || !ACCOUNT_ID_PATTERN.test(account ?? '')) {
      throw new BadRequestException('Unknown account');
    }
    const pausedUntil = accountPauseUntil(durationMinutes);
    await assertTheirLogin(this.prisma, ownerId, id, actorId, engine, account);
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId }, select: { engines: true, accountNames: true },
    });
    if (!runner) throw new NotFoundException('runner not found');
    const reported = namedRunnerEngines(runner)?.find((entry) => entry.engine === engine)
      ?.accounts?.find((entry) => entry.id === account);
    if (!reported) throw new NotFoundException('That account is not one this runner reports');
    const until = pausedUntil?.toISOString() ?? null;
    const written = await this.changingEngine(ownerId, id, actorId, { engine, action: until ? 'PAUSE' : 'RESUME', account }, (db) => db.$executeRaw`
      UPDATE "runner"
         SET "account_pauses" = CASE
               WHEN ${until}::text IS NULL
                 THEN COALESCE("account_pauses", '{}'::jsonb) #- ARRAY[${engine}::text, ${account}::text]
               ELSE jsonb_set(
                      COALESCE("account_pauses", '{}'::jsonb), ARRAY[${engine}::text],
                      COALESCE("account_pauses" -> ${engine}::text, '{}'::jsonb)
                        || jsonb_build_object(${account}::text, ${until}::text))
             END
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid`);
    if (written === 0) throw new NotFoundException('runner not found');
    return { ...reported, pausedUntil: until };
  }

  /** @deprecated Codex's route; read removeAccount. */
  removeCodexAccount(ownerId: string, id: string, account: string, actorId = ownerId): Promise<RunnerAccountRemoveState> {
    return this.removeAccount(ownerId, id, 'codex', account, actorId);
  }

  /**
   * Ask this runner to install one engine's CLI. The next heartbeat picks it up; the runner
   * reports the command it is running, then whether it worked.
   *
   * This is deliberately not the same thing as the runner's on-demand install, which only runs
   * on a machine that consented at register time (RunnerConfig.AutoInstallEngines) and otherwise
   * fails the session with "not installed" and no way forward from the UI. Pressing Install here
   * IS the consent, for this engine on this machine, so the runner honours it either way.
   *
   * One at a time per machine, like the sign-in relay: a second request replaces the first, since
   * a user staring at a stuck row needs a way out that isn't waiting for a timeout.
   *
   * Cursor CLI's install, Reinstall included, goes only to a runner that knows Cursor CLI
   * (runnerKnowsEngine), and any other is refused here in words that say to update it: an older one has
   * no install for it. The heartbeat asks the polling process again (drainInstallRequest).
   */
  async startInstall(ownerId: string, id: string, engine: InstallEngine, by: By = ownerId): Promise<RunnerInstallState> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only install while connected');
    }
    if (engine === 'antigravity' && !antigravityState(runner).supported) {
      throw new BadRequestException('Antigravity needs Orbit runner 0.1.209 or newer — updates itself when idle');
    }
    if ((engine === 'grok' || engine === 'cursor' || engine === 'pi') && !runnerKnowsEngine(runner, engine)) {
      throw new BadRequestException(
        engine === 'grok' ? GROK_RUNNER_UPGRADE_ERROR : engine === 'pi' ? PI_RUNNER_UPGRADE_ERROR : CURSOR_RUNNER_UPGRADE_ERROR,
      );
    }
    const r = await this.changingEngine(ownerId, id, by, { engine, action: 'INSTALL' }, (db) => db.runner.update({
      where: { id },
      data: {
        installStatus: 'pending',
        installEngine: engine,
        installCommand: null,
        installMessage: null,
        installAt: new Date(),
        installMode: 'install',
      },
    }));
    // The heartbeat hands the install over: over the runner link, the next one is told so (markRunnerChanged).
    this.realtime?.markRunnerChanged(id);
    return installStateOf(r);
  }

  /**
   * Ask this runner to update every engine CLI on it, now.
   *
   * The same work the runner already does on its own every 30 min — this is the escape hatch for when
   * that isn't soon enough, or when it has been failing and someone wants to watch it try. It
   * shares the install relay's one slot deliberately: both drive a package manager against that
   * machine's single global prefix.
   *
   * Engines with a live session are skipped by the runner and named in the summary, so a machine
   * that is busy says so rather than quietly doing less than the button implied.
   */
  async startEngineUpdate(ownerId: string, id: string): Promise<RunnerInstallState> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only update while connected');
    }
    const r = await this.prisma.runner.update({
      where: { id },
      data: {
        installStatus: 'pending',
        // Not one engine's business: the row this reports into is the machine's.
        installEngine: null,
        installCommand: null,
        installMessage: null,
        installAt: new Date(),
        installMode: 'update',
      },
    });
    this.realtime?.markRunnerChanged(id);
    return installStateOf(r);
  }

  /**
   * Ask this runner to re-read what models its runtime CLIs offer, now.
   *
   * The model picker lists what the machine's own CLIs report, refreshed by the runner on a timer —
   * hourly, and on the spot after it installs a newer engine, so the gap this closes is a model a
   * CLI learned about some other way.
   * This is the escape hatch, in the same spirit as the engine update next to it.
   *
   * Nothing is reported back: the refreshed catalog arrives on a later heartbeat as
   * `modelCatalog`, which is the answer. So this writes one timestamp and the next heartbeat
   * clears it — no relay state to get stuck, and a second press before the first is picked up is
   * simply the same single request with a newer date.
   */
  async requestModelCatalogRefresh(ownerId: string, id: string): Promise<{ requestedAt: string }> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only refresh while connected');
    }
    const requestedAt = new Date();
    await this.prisma.runner.update({ where: { id }, data: { modelCatalogRefreshAt: requestedAt } });
    this.realtime?.markRunnerChanged(id);
    return { requestedAt: requestedAt.toISOString() };
  }

  /**
   * Ask this runner to check for a release of itself now — Update Runner Now — rather than at its
   * next periodic check, up to ten minutes away.
   *
   * It is the runner's own check, so its rules hold: it installs the release the control plane
   * assigns it (a staged rollout can still hold it back), and never while a turn is in flight —
   * then it reports `waitingForIdle` and updates once a check finds it idle. As with the model
   * catalog refresh, that state on later heartbeats is the only answer, so this writes one
   * timestamp the next heartbeat clears as it hands the request over — and wakes the runner, so
   * that heartbeat is now rather than up to half a minute from now.
   *
   * A runner that does not report its self-update state is refused: it is a release from before
   * this request, which would take it from the heartbeat and do nothing with it.
   */
  async requestSelfUpdate(ownerId: string, id: string): Promise<{ requestedAt: string }> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only update while connected');
    }
    if (!sanitizeRunnerSelfUpdate(runner.selfUpdate)) {
      throw new BadRequestException('Runner is too old to update on request — it reports no self-update state');
    }
    const requestedAt = new Date();
    await this.prisma.runner.update({ where: { id }, data: { selfUpdateRequestedAt: requestedAt } });
    this.realtime?.notifyRunnerWake(id);
    return { requestedAt: requestedAt.toISOString() };
  }

  /**
   * Update Now (docs/runner-update-drain-design.md §4, D4): install the release this runner waits
   * for now, interrupting the turns in flight. The runner stops them through its graceful stop, so
   * each session stays resumable, installs, restarts and reclaims them; the control plane then hands
   * each one its interrupted turn again as the update's continuation (dequeueTurn). Like Update
   * Runner Now, the request is one timestamp the next heartbeat hands over (`selfUpdateNow`) and
   * clears, and the runner's report — phase `restarting` with `interruptedTurns` — is the answer.
   *
   * The owner's alone, and only with `interruptTurns: true`: the owner's explicit word is what lets
   * it interrupt a turn, which an automatic update never does. Each request is recorded as a
   * `runner.self_update.now` activity, naming the owner's turns it interrupts, before it is stored. A
   * runner that does not declare self-update-now/v1 would drop it unread, and is refused with Update
   * Runner Now's "too old" sentence; one with no release waiting has nothing to install.
   */
  async updateSelfNow(
    ownerId: string,
    id: string,
    body: RunnerSelfUpdateNowRequest | undefined,
    actorId = ownerId,
  ): Promise<RunnerSelfUpdateNowResponse> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (body?.interruptTurns !== true) {
      throw new BadRequestException('interruptTurns must be true: Update Now interrupts the turns in flight');
    }
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only update while connected');
    }
    if (!runner.capabilities.includes(SELF_UPDATE_NOW_V1)) {
      throw new BadRequestException('Runner is too old to update on request — it reports no self-update state');
    }
    const report = sanitizeRunnerSelfUpdate(runner.selfUpdate);
    const phase = report?.phase;
    if (phase !== 'available' && phase !== 'draining' && phase !== 'postponed') {
      throw new BadRequestException('No update is waiting on this runner — there is nothing to install');
    }
    const turns = (await this.updateTurnsOf(ownerId, [{ id, selfUpdate: runner.selfUpdate, heartbeatDraining: true }])).get(id) ?? [];
    const requestedAt = new Date();
    await this.prisma.activity.create({
      data: {
        actorId,
        type: RUNNER_SELF_UPDATE_NOW_ACTIVITY,
        payload: {
          runnerId: id,
          interruptTurns: true,
          phase,
          targetVersion: report?.targetVersion ?? null,
          sessionIds: turns.map((turn) => turn.id),
        },
        credentialKind: 'LOGIN',
      },
    });
    await this.prisma.runner.update({ where: { id }, data: { selfUpdateNowRequestedAt: requestedAt } });
    this.realtime?.notifyRunnerWake(id);
    return { requestedAt: requestedAt.toISOString(), turns: turns.length };
  }

  /**
   * Later (docs/runner-update-drain-design.md §4): put the release this runner waits to install off
   * until `until`. The runner ends its drain at once and takes work again, and at `until` waits for
   * idle again under a fresh one-hour limit. Like Update Runner Now, the request is one timestamp the
   * next heartbeat hands over (`postponeSelfUpdateUntil`) and clears, and the runner's report —
   * phase `postponed` with `postponedUntil` — is the answer.
   *
   * `until` is capped at 09:00 tomorrow in the owner's zone (D2), which the client names. Owner only;
   * each request is recorded as a `runner.self_update.postponed` activity before it is stored. A
   * runner that does not declare self-update-postpone/v1 would drop it unread, and is refused with
   * Update Runner Now's "too old" sentence; one with no release waiting has nothing to postpone.
   */
  async postponeSelfUpdate(
    ownerId: string,
    id: string,
    body: RunnerSelfUpdatePostponeRequest | undefined,
    actorId = ownerId,
  ): Promise<RunnerSelfUpdatePostponeResponse> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only postpone its update while connected');
    }
    if (!runner.capabilities.includes(SELF_UPDATE_POSTPONE_V1)) {
      throw new BadRequestException('Runner is too old to update on request — it reports no self-update state');
    }
    const report = sanitizeRunnerSelfUpdate(runner.selfUpdate);
    const phase = report?.phase;
    if (phase !== 'available' && phase !== 'draining' && phase !== 'postponed') {
      throw new BadRequestException('No update is waiting on this runner — there is nothing to postpone');
    }
    const now = new Date();
    const { until, capped } = postponeUntil(now, body);
    await this.prisma.activity.create({
      data: {
        actorId,
        type: RUNNER_SELF_UPDATE_POSTPONED_ACTIVITY,
        payload: {
          runnerId: id,
          until: until.toISOString(),
          asked: typeof body?.until === 'string' ? body.until : null,
          timeZone: typeof body?.timeZone === 'string' ? body.timeZone : null,
          capped,
          phase,
          targetVersion: report?.targetVersion ?? null,
        },
        credentialKind: 'LOGIN',
      },
    });
    await this.prisma.runner.update({ where: { id }, data: { selfUpdatePostponeUntil: until } });
    this.realtime?.notifyRunnerWake(id);
    return { until: until.toISOString() };
  }

  /**
   * Check again (docs/claude-region-check-contract.md §7): have this runner check where its Claude connection to
   * Anthropic comes out now, rather than at its next check, up to five minutes away.
   *
   * It writes one timestamp, which every heartbeat of the runner hands over as `regionCheckRequest` until a check at or
   * after it reaches GET /runner/region-check, and wakes the runner so that heartbeat is now. It answers with that
   * timestamp; the check's result lands in runner.region like any other. A second press before a check has answered the
   * first asks again with a newer date, which the runner checks once more for.
   *
   * Refused while the machine is offline, as the runner list reads it (`online`): nothing would answer. Refused for a
   * runner that does not declare claude-region/v1: it would never check, and the request would wait for nothing.
   */
  async requestRegionCheck(ownerId: string, id: string): Promise<ClaudeRegionCheckRequest> {
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: { status: true, capabilities: true, ...RUNNER_BEATS },
    });
    if (!runner) throw new NotFoundException('runner not found');
    if (!runnerIsOnline(runner)) {
      throw new BadRequestException('Runner is offline — it can only check while connected');
    }
    if (!runner.capabilities.includes(CLAUDE_REGION_V1)) {
      throw new BadRequestException('Runner is too old to check its Claude region — update it, then try again.');
    }
    const requestedAt = new Date();
    await this.prisma.runner.update({ where: { id }, data: { regionCheckRequestedAt: requestedAt } });
    this.realtime?.notifyRunnerWake(id);
    return { requestedAt: requestedAt.toISOString() };
  }

  /**
   * Ask this runner what local Claude Code conversations already sit under a directory.
   *
   * Only the runner can answer: `~/.claude/projects` is on its disk and the control plane never
   * sees it. Unlike the per-workspace directory probe, this names a bare path — it is asked while
   * a directory is being typed into the new-workspace form, before there is a workspace row to
   * key an answer to.
   *
   * One slot per machine, like the sign-in and install relays, because it answers whatever path
   * was typed last: a second ask replaces the first rather than queueing behind it. The previous
   * answer is deliberately left in place — `getClaudeHistory` only ever returns one whose path
   * matches what was asked, so re-asking about the same directory shows the last answer at once
   * while a fresh scan runs, and an answer about a different one is never shown at all.
   */
  async requestClaudeHistory(ownerId: string, id: string, workDir: string) {
    const path = (workDir ?? '').trim();
    if (!path) throw new BadRequestException('workDir is required');
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    if (runner.status === 'OFFLINE') {
      throw new BadRequestException('Runner is offline — it can only look while connected');
    }
    await this.prisma.runner.update({
      where: { id },
      data: { claudeHistoryStatus: 'pending', claudeHistoryPath: path, claudeHistoryAt: new Date() },
    });
    this.realtime?.markRunnerChanged(id);
    return { workDir: path, status: 'pending' };
  }

  /**
   * What this runner last reported for a directory — the answer the new-workspace form waits on.
   *
   * The stored answer is returned ONLY when it is about the path being asked about, checked at
   * both ends (the request the relay holds, and the path inside the answer itself). A form where
   * someone keeps typing asks about several directories in a row, and an answer arriving late for
   * an abandoned one must read as nothing-yet rather than as the verdict on what is in the field
   * now — offering to import another project's history would be the worst possible misread.
   */
  async getClaudeHistory(reader: WorkReader, id: string, workDir: string) {
    const { ownerId } = viewerFrom(reader);
    const path = (workDir ?? '').trim();
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: {
        claudeHistoryStatus: true,
        claudeHistoryPath: true,
        claudeHistoryAt: true,
        claudeHistoryResult: true,
      },
    });
    if (!runner) throw new NotFoundException('runner not found');
    const asked = (runner.claudeHistoryPath ?? '').trim();
    const stored = runner.claudeHistoryResult as unknown as RunnerClaudeHistoryResult | null;
    const answers = !!path && asked === path && stored?.workDir === path;
    return {
      workDir: path,
      // 'pending' while the runner has yet to answer; the form polls on that and stops on the
      // rest. A machine that has never been asked reports 'idle' rather than an empty string.
      status: asked === path ? (runner.claudeHistoryStatus ?? 'idle') : 'idle',
      requestedAt: asked === path ? (runner.claudeHistoryAt?.toISOString() ?? null) : null,
      result: answers ? await this.historySeen(reader, stored) : null,
    };
  }

  /** A directory's history less the conversations the reader does not see: Orbit's own leave transcripts there too. */
  private async historySeen(reader: WorkReader, history: RunnerClaudeHistoryResult): Promise<RunnerClaudeHistoryResult> {
    const viewer = viewerFrom(reader);
    if (seesAll(viewer)) return history;
    const idsOf = ({ claudeSessionId }: { claudeSessionId: string }) => [claudeSessionId, importForkSessionId(claudeSessionId)];
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s.runtime_session_id AS id FROM session s
       WHERE s.owner_id = ${viewer.ownerId}::uuid AND s.runtime_session_id = ANY(${history.transcripts.flatMap(idsOf)})
         AND NOT ${visibleSql(viewer, 'session', 's')}`;
    const hidden = new Set(rows.map((row) => row.id));
    const [transcripts, left] = [false, true].map((theirs) =>
      history.transcripts.filter((transcript) => idsOf(transcript).some((id) => hidden.has(id)) === theirs));
    return {
      ...history, transcripts,
      conversations: history.conversations - left.length,
      events: history.events - left.reduce((sum, { messages }) => sum + messages, 0),
    };
  }

  /**
   * Ask this runner what is at a path on its disk: the folder a machine's first workspace would run in, asked while it
   * is being chosen (docs/first-workspace-contract.md §2.1).
   *
   * The Claude history relay's shape, for its reasons: only the runner can look, there is no workspace row yet to key an
   * answer to, and it answers whatever path was asked last — one slot per machine, a second ask replacing the first.
   * The previous answer stays in the row; `getDirProbe` only ever returns one about the path it is asked for.
   *
   * Refused while the machine is offline, as the runner list reads it (`online`): nothing would answer.
   */
  async requestDirProbe(ownerId: string, id: string, asked: unknown) {
    const path = typeof asked === 'string' ? asked.trim() : '';
    if (!path) throw new BadRequestException('path is required');
    if (path.length > DIR_PROBE_MAX_PATH) {
      throw new BadRequestException(`path is longer than ${DIR_PROBE_MAX_PATH} characters`);
    }
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId }, select: { status: true, ...RUNNER_BEATS } });
    if (!runner) throw new NotFoundException('runner not found');
    if (!runnerIsOnline(runner)) {
      throw new BadRequestException('Runner is offline — it can only look while connected');
    }
    await this.prisma.runner.update({
      where: { id },
      data: { dirProbeStatus: 'pending', dirProbePath: path, dirProbeAt: new Date() },
    });
    // Someone is watching the folder they typed, as with a sign-in (startLogin): the runner picks the
    // question up on a heartbeat now rather than up to half a minute from now.
    this.realtime?.notifyRunnerWake(id);
    return { path, status: 'pending' as const };
  }

  /**
   * What this runner last reported about a path — the answer the folder picker waits on
   * (docs/first-workspace-contract.md §2.2): only ever one about the path asked for (dirProbeAnswerOf).
   * Enriches existing paths with `inUse` (whether an active workspace on this runner already uses that
   * directory) and, for older runners that have not yet reported `repoUrl`, falls back to the caller's
   * most recent workspace checkout record at that path.
   */
  async getDirProbe(ownerId: string, id: string, asked: unknown): Promise<DirProbeAnswer> {
    const path = typeof asked === 'string' ? asked.trim() : '';
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: { dirProbeStatus: true, dirProbePath: true, dirProbeResult: true },
    });
    if (!runner) throw new NotFoundException('runner not found');
    const answer = dirProbeAnswerOf(runner, path);
    if (!answer.result?.exists) return answer;
    const paths = answer.result.path === path ? [answer.result.path] : [answer.result.path, path];
    const rows = (await this.prisma.workspaceMachine?.findMany({
      where: { runnerId: id, workDir: { in: paths }, workspace: { systemPurpose: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: {
        ownerId: true,
        deletedAt: true,
        gitRemotes: true,
        workspace: { select: { deletedAt: true, repoUrl: true } },
      },
    })) ?? [];
    const inUse = rows.some((row) => row.deletedAt === null && row.workspace.deletedAt === null);
    let repoUrl = answer.result.repoUrl;
    if (repoUrl === undefined && answer.result.isGit) {
      for (const row of rows) {
        if (row.ownerId !== ownerId) continue;
        const remotes = row.gitRemotes && typeof row.gitRemotes === 'object' && !Array.isArray(row.gitRemotes)
          ? (row.gitRemotes as Record<string, unknown>)
          : null;
        const candidate = sanitizeProbeRepoUrl(remotes?.origin) ?? sanitizeProbeRepoUrl(row.workspace.repoUrl);
        if (candidate) {
          repoUrl = candidate;
          break;
        }
      }
    }
    if (!inUse && repoUrl === answer.result.repoUrl) return answer;
    return {
      ...answer,
      result: {
        ...answer.result,
        ...(repoUrl !== undefined ? { repoUrl } : {}),
        ...(inUse ? { inUse: true } : {}),
      },
    };
  }

  async requestWorktreeReclaim(ownerId: string, id: string, includeIdle: boolean): Promise<WorktreeReclaimAnswer> {
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: {
        status: true, capabilities: true, ...RUNNER_BEATS,
        worktreeReclaimId: true, worktreeReclaimStatus: true, worktreeReclaimIncludeIdle: true,
        worktreeReclaimAt: true, worktreeReclaimResult: true,
      },
    });
    if (!runner) throw new NotFoundException('runner not found');
    if (!runnerIsOnline(runner)) throw new BadRequestException('Runner is offline — it can only reclaim checkouts while connected');
    if (!runner.capabilities.includes(WORKTREE_RECLAIM_CAPABILITY)) {
      throw new BadRequestException('This runner is too old to reclaim worktrees on request — update it, then try again.');
    }
    const current = worktreeReclaimAnswerOf(runner);
    if (current?.status === 'pending') {
      if (current.includeIdle === includeIdle) return current;
      throw new ConflictException('A worktree reclaim is already running on this runner');
    }

    const operationId = randomUUID();
    const requestedAt = new Date();
    const written = await this.prisma.runner.updateMany({
      where: {
        id, ownerId,
        OR: [{ worktreeReclaimStatus: null }, { worktreeReclaimStatus: { in: ['done', 'failed'] } }],
      },
      data: {
        worktreeReclaimId: operationId,
        worktreeReclaimStatus: 'pending',
        worktreeReclaimIncludeIdle: includeIdle,
        worktreeReclaimAt: requestedAt,
        worktreeReclaimResult: Prisma.DbNull,
      },
    });
    if (written.count === 0) {
      const raced = await this.getWorktreeReclaim(ownerId, id);
      if (raced.status === 'pending' && raced.includeIdle === includeIdle) return raced;
      throw new ConflictException('A worktree reclaim is already running on this runner');
    }
    this.realtime?.notifyRunnerWake(id);
    return { operationId, status: 'pending', includeIdle, requestedAt: requestedAt.toISOString() };
  }

  async getWorktreeReclaim(ownerId: string, id: string, operationId?: string): Promise<WorktreeReclaimAnswer> {
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: {
        worktreeReclaimId: true, worktreeReclaimStatus: true, worktreeReclaimIncludeIdle: true,
        worktreeReclaimAt: true, worktreeReclaimResult: true,
      },
    });
    if (!runner) throw new NotFoundException('runner not found');
    const answer = worktreeReclaimAnswerOf(runner);
    if (!answer || (operationId && answer.operationId !== operationId)) {
      throw new NotFoundException('worktree reclaim operation not found');
    }
    return answer;
  }

  /** The machine's resources as its presence row keeps them (runner-resources.ts). */
  async getResources(ownerId: string, id: string): Promise<RunnerResourcesAnswer> {
    const runner = await this.prisma.runner.findFirst({
      where: { id, ownerId },
      select: { presence: { select: { resources: true } } },
    });
    if (!runner) throw new NotFoundException('runner not found');
    return runnerResourcesAnswerOf(runner.presence?.resources);
  }

  /** Current install-relay state, for the row to poll. */
  async getInstallState(ownerId: string, id: string): Promise<RunnerInstallState> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    return installStateOf(runner);
  }

  /**
   * Clear an install from the row so its state stops being reported.
   *
   * Note what this does not do: the installer already running on that machine keeps going —
   * `sh -c "curl … | bash"` is not ours to interrupt halfway, and a half-installed CLI is worse
   * than a finished one. This dismisses the row's state; the next heartbeat's engine probe
   * reports whatever actually ended up on disk.
   */
  async cancelInstall(ownerId: string, id: string): Promise<RunnerInstallState> {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    const r = await this.prisma.runner.update({
      where: { id },
      data: {
        installStatus: null,
        installEngine: null,
        installCommand: null,
        installMessage: null,
        installAt: null,
        installMode: null,
      },
    });
    return installStateOf(r);
  }

  async rotateToken(ownerId: string, id: string, by: By = ownerId) {
    const runner = await this.prisma.runner.findFirst({ where: { id, ownerId } });
    if (!runner) throw new NotFoundException('runner not found');
    await refuseManagedRunnerRotation(this.prisma, id);
    const token = generateToken(32);
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.runner.update({ where: { id }, data: { tokenHash: sha256(token) } });
      await recordForTeam(tx, ownerId, by, 'team.runner_token_rotated', { runnerId: id, name: runner.displayName || runner.name });
    }, loggedRetry(this.logger, 'runners.rotateToken'));
    return { token };
  }

  async removeRunner(ownerId: string, id: string, by: string | AuditActor = ownerId) {
    await deleteRunnerWithWorkspaces(this.prisma, id, ownerId, by);
    return { ok: true };
  }
}

/** Project a runner row onto the browser-facing install-relay view. */
export function installStateOf(r: {
  installStatus: string | null;
  installEngine: string | null;
  installCommand: string | null;
  installMessage: string | null;
  installMode?: string | null;
}): RunnerInstallState {
  return {
    status: (r.installStatus as RunnerInstallState['status']) ?? null,
    engine: r.installStatus ? ((r.installEngine as InstallEngine) ?? null) : null,
    command: r.installCommand,
    message: r.installMessage,
    // A row written before updates shared this relay is an install, which is also what a client
    // that doesn't know about modes assumes.
    mode: r.installStatus ? (r.installMode === 'update' ? 'update' : 'install') : null,
  };
}

/** What a runner that does not declare account removal is told: the machine cannot do this, and
 *  the only thing that changes that is updating it. The heartbeat refuses the same request in the
 *  same words — it cannot import this one, since that file already imports this module. */
const ACCOUNT_REMOVE_TOO_OLD: Record<string, string> = {
  codex: 'This runner is too old to remove a Codex account — update it, then try again.',
  claude: 'This runner is too old to remove a Claude account — update it, then try again.',
  antigravity: 'This runner is too old to remove an Antigravity account — update it, then try again.',
  kimi: 'This runner is too old to remove a Kimi account — update it, then try again.',
  cursor: 'This runner is too old to remove a Cursor account — update it, then try again.',
};

/** The capability each engine's removal needs the runner to declare. */
const ACCOUNT_REMOVE_CAPABILITIES: Record<string, string> = {
  codex: CODEX_ACCOUNT_REMOVE_V1,
  claude: CLAUDE_ACCOUNT_REMOVE_V1,
  antigravity: ANTIGRAVITY_ACCOUNT_REMOVE_V1,
  kimi: KIMI_ACCOUNT_REMOVE_V1,
  cursor: CURSOR_ACCOUNT_REMOVE_V1,
};

/** What a runner declares when it signs `engine`'s Default out on request (runner-go default_sign_out.go): for Grok, whose
 *  one login it is, that it signs out any login. */
export function defaultSignOutCapability(engine: LoginEngine): string {
  return engineKeepsAccounts(engine) ? `${engine}-default-sign-out/v1` : ACCOUNT_SIGN_OUT_V1;
}

/** Project a runner row onto the browser-facing account-removal view. */
export function accountRemoveStateOf(r: {
  accountRemoveEngine?: string | null;
  codexAccountRemoveAccount?: string | null;
  codexAccountRemoveStatus?: string | null;
  codexAccountRemoveMessage?: string | null;
  codexAccountRemoveSessions?: string[] | null;
  sessions?: RunnerAccountRemoveSession[];
}): RunnerAccountRemoveState {
  // Only a refusal over sessions in the account lists any; every other state leaves the field out.
  const sessions = r.codexAccountRemoveStatus === 'failed' ? (r.sessions ?? []) : [];
  // A pending removal that names sessions is waiting on them to move off the account
  // (RunnerApiController.applyAccountRemoveResult).
  const moving = r.codexAccountRemoveStatus === 'pending' ? (r.codexAccountRemoveSessions?.length ?? 0) : 0;
  return {
    // A row written before accounts-per-engine meant Codex.
    engine: (r.accountRemoveEngine as LoginEngine) ?? 'codex',
    account: r.codexAccountRemoveStatus ? (r.codexAccountRemoveAccount ?? null) : null,
    status: (r.codexAccountRemoveStatus as RunnerAccountRemoveState['status']) ?? null,
    message: r.codexAccountRemoveStatus ? (r.codexAccountRemoveMessage ?? null) : null,
    ...(sessions.length > 0 ? { sessions } : {}),
    ...(moving > 0 ? { moving } : {}),
  };
}

/**
 * The sessions each runner's refused account removal named, by runner: only what the reader sees and only
 * those assigned to that runner, so a report cannot name anyone else's. Read live, so a title renamed
 * since the refusal reads as it is now; a session deleted since is left out.
 */
export async function accountRemoveSessionsOf(
  db: Pick<PrismaService, 'session' | 'projectLanding'>,
  reader: WorkReader,
  runners: Array<{ id: string; codexAccountRemoveStatus?: string | null; codexAccountRemoveSessions?: string[] | null }>,
): Promise<Map<string, RunnerAccountRemoveSession[]>> {
  const out = new Map<string, RunnerAccountRemoveSession[]>();
  const named = runners.filter((r) => r.codexAccountRemoveStatus === 'failed' && (r.codexAccountRemoveSessions?.length ?? 0) > 0);
  if (named.length === 0) return out;
  const rows = await db.session.findMany({
    where: {
      ...seenWhere(reader, 'session'),
      OR: named.map((r) => ({ assignedRunnerId: r.id, id: { in: r.codexAccountRemoveSessions ?? [] } })),
    },
    // What the word each one reads on the wire is derived from (sessions/session-legacy-words.ts).
    select: { id: true, title: true, ...LEGACY_STATUS_SELECT, assignedRunnerId: true },
    orderBy: { createdAt: 'asc' },
  });
  const landings = await readLandingSettlements(db, rows);
  for (const row of rows) {
    if (!row.assignedRunnerId) continue;
    const list = out.get(row.assignedRunnerId) ?? [];
    list.push({ id: row.id, title: row.title, status: legacySessionStatus(row, landings.get(row.id)) });
    out.set(row.assignedRunnerId, list);
  }
  return out;
}


/**
 * A device enrollment nobody has decided is open to whoever holds its code — that is the device
 * flow. Once approved or denied it is the account's it was decided in, by `approvedById` either way: to
 * every other account the code is one that names nothing, so its machine's name and host, and whether
 * it exists at all, stay that account's. One decided before 2390 was in its person's own.
 */
function decidedByAnother(s: { status: string; approvedById: string | null; accountId: string | null }, ownerId: string): boolean {
  return s.status !== 'PENDING' && (s.accountId ?? s.approvedById) !== ownerId;
}

/**
 * The answer to deciding a device enrollment already decided — by this account, since any other is
 * answered 404 before it gets here: the same decision is answered as it stands, the other is a 409
 * that says what it was.
 */
function deviceDecidedAlready(
  s: { status: string; name: string; runnerId: string | null },
  wanted: 'APPROVED' | 'DENIED',
) {
  const decision = s.status === 'DENIED' ? 'DENIED' : 'APPROVED';
  if (decision === wanted) {
    return decision === 'APPROVED'
      ? { ok: true, name: s.name, replaced: false, runnerId: s.runnerId }
      : { ok: true, name: s.name };
  }
  throw new ConflictException({
    code: 'DEVICE_ENROLLMENT_DECIDED',
    message:
      decision === 'DENIED'
        ? 'This registration request was denied — run `orbit register` again'
        : 'This registration request was already approved',
  });
}
