import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, type ManagedSandbox, type ManagedSandboxEvent, type ManagedSandboxKind } from '@prisma/client';
import { PermissionMode, type ShellStepSandboxKind, toUuid, uuidToBase62 } from '@orbit/shared';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { noPlanReason, planEnded, planEndedFor, planNotStarted, type SandboxAllowanceHold, TEAM_PLAN_NOT_STARTED } from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { billingEnabled } from '../accounts/billing-switch';
import { askerOf, personOfProject, SESSION_ASKER } from '../auth/work-people';
import { seenAmong, visibleUnderSql } from '../auth/work-places';
import { seesAll, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { PrismaService } from '../prisma/prisma.service';
import {
  EVERY_ACCOUNT,
  enabledAccountsOnly,
  MANAGED_RUNNER_ELIGIBILITY,
  managedRunnerNotEligibleReason,
  type ManagedRunnerEligibility,
} from './managed-runner-eligibility';
import { accountSandboxesEnabled, inSandboxAccount, SANDBOX_SWITCH, SANDBOXES_TURNED_OFF } from './managed-sandbox-capacity';
import { EXEC_SANDBOX_STATES } from './sandbox-exec-records';
import { SANDBOX_PURPOSE_RELEASE } from './sandbox-exec-protocol';
import { sandboxMountViews, type SandboxMountView } from './sandbox-mount-records';
import { PREVIEW_COMMAND_MAX, PREVIEW_CWD_MAX, PUBLIC_PREVIEW_MAX_MINUTES, type SandboxPreviewView } from './sandbox-preview';
import {
  fetchGroupedSandboxPage,
  parseAccountSandboxPageQuery,
  SANDBOX_HISTORY_GROUPS,
} from './sandbox-account-page';
import {
  fetchRunnerSandboxPage,
  parseRunnerSandboxPageQuery,
  recentlyEndedWhere,
  runnerSandboxBucketWhere,
  runnerSandboxQueryWhere,
  runnerSandboxStateWhere,
} from './sandbox-runner-page';
import { heldMessage, queuedReceiptMessage, saidHold } from './sandbox-queue';
import { LIVE_ROUTE, SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';
import { sandboxMonthUsageByAccount, sandboxUsage, sandboxUsageByKind, type SandboxUsage, type SandboxUsageByKind } from './sandbox-usage';
import { SANDBOX_RUNTIME, type SandboxRuntime } from './sandbox-worker';

/**
 * The sandbox control routes' one rule set (docs/sandbox-design.md §7.1, §8 "Auth"), shared by the runner's door
 * (`/runner/sandboxes`, the runner credential) and the owner's (`/sandboxes`, the web login). The doors only say who
 * is asking; everything below is the same for both:
 *
 *   - the account is the boundary (S9): every read and write is by `accountId`, and another account's sandbox is
 *     404 on every route, as a sandbox that does not exist is;
 *   - a call that names a session must name a LIVE session of the account assigned to the calling runner, else 403;
 *     one that names none is the owner's own terminal (S17) and runs for no session, except that the owner's wake of a
 *     sandbox with a preview keeps its session (managed-sandbox-capacity.ts `ownerWakeSession`);
 *   - create, wake, expose and unexpose are refused in Plan and Don't Ask, from the stricter of `permissionMode` and
 *     `actualPermissionMode` of the named session, whichever way the call arrived (tool, CLI or a direct call). Best
 *     effort by design: a call that drops the header is the owner's path (S17);
 *   - create, wake, extend and expose ask the managed runners' eligibility rule (S18), disabled accounts excluded;
 *   - a create says what the sandbox is for, in `purpose` (§5): one without it, or with a blank one, is refused 400
 *     SANDBOX_PURPOSE_REQUIRED, and one over 200 characters 400 SANDBOX_PURPOSE_TOO_LONG;
 *   - while the account's owner has sandboxes turned off in Settings (the preference `sandboxesEnabled`, §3), create
 *     and wake are refused 403 SANDBOXES_TURNED_OFF (managed-sandbox-capacity.ts); list, stop and delete still answer.
 *
 * Settings → Sandboxes reads three more routes at the owner's door (§9): every sandbox the account has had, one
 * sandbox's history, and the account's core-hours.
 *
 * A sandbox waiting for room (§16.5) answers `state: "QUEUED"` with `queuePosition` and `queuedAt` at both doors, in
 * a receipt and in every list. A create or a wake queued at the call also carries `message`, the sentence that says
 * so. None of it carries a figure of the quota, or a time at which the waiting stops: since S35 there is none.
 */

/** The sandboxes the kept lists read, over the row `c`: those not deleted, and the deleted `recentlyEndedWhere` may pick. */
const KEPT = Prisma.sql`(c.state <> 'PURGED' OR c.stopped_at > now() - interval '2 days')`;

export const SANDBOX_REFUSED_IN_MODE = 'SANDBOX_REFUSED_IN_MODE';
export const SANDBOX_SESSION_REFUSED = 'SANDBOX_SESSION_REFUSED';
export {
  SANDBOX_NOT_RUNNING,
  SANDBOX_TTL_OVER_MAX,
  extractLandingStepIdFromPurpose,
  tagPurposeWithLandingStep,
} from './sandbox-lifecycle';
import { extractLandingStepIdFromPurpose, tagPurposeWithLandingStep } from './sandbox-lifecycle';
export const SANDBOXES_UNAVAILABLE = 'SANDBOXES_UNAVAILABLE';
/** A session asked to exec into, stop, wake, extend or delete a landing SHELL step's sandbox (§6.4.1). */
export const SANDBOX_LANDING_STEP_LOCKED = 'SANDBOX_LANDING_STEP_LOCKED';

/**
 * A landing SHELL step's sandbox (agent-first-landing.md §6.4.1): created by the platform for the claim that runs the
 * step, so tagged with the step and made by no session. A `SANDBOX_SMOKE` verifier's sandbox carries the same tag but
 * names the verifier session that created it.
 */
export function isLandingShellStepSandbox(row: Pick<ManagedSandbox, 'purpose' | 'createdBySessionId'>): boolean {
  return row.createdBySessionId === null && extractLandingStepIdFromPurpose(row.purpose) !== null;
}

/** The purpose a landing SHELL step's sandbox is created with: its step tag, then the claim generation it is for. */
export function landingShellStepSandboxPurpose(stepId: string, claimGeneration: string, stepName: string): string {
  return tagPurposeWithLandingStep(`${landingShellAttemptMark(claimGeneration)} ${stepName}`, stepId);
}

/** The part of a landing SHELL step sandbox's purpose that names the claim generation (attempt) it was made for. */
export function landingShellAttemptMark(claimGeneration: string): string {
  return `landing shell attempt ${claimGeneration}:`;
}
export const SANDBOX_PURPOSE_REQUIRED = 'SANDBOX_PURPOSE_REQUIRED';
export const SANDBOX_PURPOSE_TOO_LONG = 'SANDBOX_PURPOSE_TOO_LONG';
/** The longest purpose a sandbox keeps, in characters (`managed_sandbox.purpose`, migration 2199). */
export const SANDBOX_PURPOSE_MAX = 200;
export { SANDBOXES_TURNED_OFF } from './managed-sandbox-capacity';

/** What turning the account's switch off stops: every sandbox that holds compute, is on its way to, or is queued for room. */
const TURN_OFF_STOPS: ManagedSandbox['state'][] = ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'WAKING', 'QUEUED'];

/** The modes a session cannot make or wake a sandbox in: what runs in one is not reviewable there (S4). */
const REFUSED_MODES: readonly string[] = [PermissionMode.PLAN, PermissionMode.DONT_ASK];

export class SandboxCreateDto {
  @IsOptional() @IsIn(['LINUX', 'ANDROID', 'WINDOWS', 'MACOS']) kind?: 'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS';
  /** A curated profile of its kind: Android's `api36-phone` (default) or `api36-tablet`, Windows' `win11-dev` or macOS' `macos26-dev` (each its kind's default and only profile). */
  @IsOptional() @IsString() profile?: string;
  /** What the sandbox is for, in one short sentence. Required: optional here so that create refuses its absence in its own words. */
  @IsOptional() @IsString() purpose?: string | null;
  @IsOptional() @IsString() @MaxLength(512) image?: string;
  /**
   * Cores, in steps of 0.5: the one size a sandbox chooses. Its memory and its disk follow (sandbox-sizes.ts). What it may be is
   * admission's to say, in its own words (managed-sandbox-capacity.ts), so no bound is set here.
   */
  @IsOptional() @IsNumber() cpu?: number;
  /** No longer an input. A runner from before memory followed CPU may still send it: accepted only when it is what `cpu` gives. */
  @IsOptional() @IsNumber() memoryGiB?: number;
  /** No longer an input. A runner from before disk followed CPU may still send it: accepted only when it is what `cpu` gives. */
  @IsOptional() @IsNumber() diskGiB?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100_000) ttlMinutes?: number;
  @IsOptional() @IsIn(['checkout', 'none']) seed?: 'checkout' | 'none';
}

export class SandboxWakeDto {
  @IsOptional() @IsInt() @Min(1) @Max(100_000) ttlMinutes?: number;
  /** A new CPU for this run, and its memory with it; absent, both as they were. */
  @IsOptional() @IsNumber() cpu?: number;
  /** An older runner's, as on create. */
  @IsOptional() @IsNumber() memoryGiB?: number;
}

export class SandboxExtendDto {
  @IsInt() @Min(1) @Max(100_000) minutes!: number;
}

export class SandboxExposeDto {
  /** The port the app in the sandbox listens on, 1024–65535. Its bounds are sandbox-preview.ts's to refuse, with its own code. */
  @IsNumber() port!: number;
  /** `public` asks the owner for public access; it never grants it. */
  @IsOptional() @IsIn(['owner', 'public']) visibility?: 'owner' | 'public';
  /** The public grant's lifetime once the owner confirms: 24 hours by default, at most seven days. */
  @IsOptional() @IsInt() @Min(1) @Max(PUBLIC_PREVIEW_MAX_MINUTES) publicMinutes?: number;
  /** Optional command to start and supervise for this preview, and restart after each wake. Stored as plain text; never logged. */
  @IsOptional() @IsString() @MaxLength(PREVIEW_COMMAND_MAX) command?: string;
  /** Optional absolute working directory in the sandbox for `command` (`/work` by default). */
  @IsOptional() @IsString() @MaxLength(PREVIEW_CWD_MAX) cwd?: string;
}

export class SandboxUnexposeDto {
  @IsNumber() port!: number;
}

/** Who is asking: the account, and for the runner's door the runner and the session header it carried. */
export interface SandboxCaller {
  accountId: string;
  /** The person whose request started or woke the sandbox at the owner's web door. */
  actorId?: string | null;
  /** The calling runner; null at the owner's web door. */
  runnerId: string | null;
  /** `X-Orbit-Session-Id`, unread. Only the runner's door has one. */
  sessionHeader?: string;
}

/** A sandbox as the routes answer it (ids are encoded for the wire by the response layer). */
export interface SandboxView {
  kind: ManagedSandbox['kind'];
  profile: string | null;
  id: string;
  state: ManagedSandbox['state'];
  /** What it is for, as its creator said; null on one made before create asked (migration 2199). */
  purpose: string | null;
  imageRef: string;
  imageDigest: string | null;
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
  runsForSessionId: string | null;
  createdBySessionId: string | null;
  ttlMinutes: number;
  stopsAt: string | null;
  stopReason: ManagedSandbox['stopReason'];
  purgeAt: string | null;
  purgedAt?: string | null;
  diskUsedBytes: string | null;
  failure: string | null;
  seedFailure: string | null;
  createdAt: string;
  /**
   * Its worktree mount, on the lists only, and only when there is one to show (docs/sandbox-worktree-mount-plan.md
   * §6.2.3): the live one, or the newest when it ended by itself, with why.
   */
  mount?: SandboxMountView;
  /** Its preview routes (sandbox-preview.ts), on the lists only, and only while previews are on. */
  previews?: SandboxPreviewView[];
  /** On one session's list, when that session was deliberately ended: its owner's wake is refused SANDBOX_SESSION_ENDED. */
  sessionEnded?: true;
  /** While QUEUED (§16.5): its place in the order of asking, and when it last joined the queue. */
  queuePosition: number | null;
  queuedAt: string | null;
  /** When its latest run started (a wake starts a new one); null until it has run. */
  runStartedAt: string | null;
  /** When it last stopped; null while it runs or wakes, and on one that never stopped. */
  stoppedAt: string | null;
  /** When it was asked for: the create call, or the latest wake call. */
  requestedAt: string;
  /**
   * On a create or a wake queued at the call, or a stop that cancelled a pre-run sandbox: the sentence that says so. On
   * every read of one with `hold`: why it is held.
   */
  message?: string;
  /** While QUEUED and waiting for no room: which of its account's or member's allowances holds it (`saidHold`). It has no position then. */
  hold?: SandboxAllowanceHold;
  /** With `hold` or `stopReason` PLAN_NOT_STARTED, when the team had a plan before and it had ended. */
  planEnded?: true;
  /** Present when tagged for a `SANDBOX_SMOKE` `ProjectLandingPlanStep` (Agent-First Landing §6.4). */
  landingStepId?: string;
}

/** `queuePosition` is the caller's to read (sandbox-queue.ts): it is another row's business, not this one's. */
export function sandboxView(row: ManagedSandbox, queuePosition: number | null = null, planEnded = false): SandboxView {
  const queued = row.state === 'QUEUED';
  const hold = queued ? saidHold(row) : null;
  const landingStepId = extractLandingStepIdFromPurpose(row.purpose);
  return {
    id: row.id, kind: row.kind, profile: row.androidProfile ?? row.windowsProfile ?? row.macosProfile,
    state: row.state,
    purpose: row.purpose,
    imageRef: row.imageRef,
    imageDigest: row.imageDigest,
    cpuMillis: row.cpu,
    memoryMiB: row.memoryMiB,
    diskGiB: row.diskGiB,
    runsForSessionId: row.runsForSessionId,
    createdBySessionId: row.createdBySessionId,
    ttlMinutes: row.ttlMinutes,
    stopsAt: row.stopsAt?.toISOString() ?? null,
    stopReason: row.stopReason,
    purgeAt: row.purgeAt?.toISOString() ?? null,
    diskUsedBytes: row.diskUsedBytes === null ? null : row.diskUsedBytes.toString(),
    failure: row.failure,
    seedFailure: row.seedFailure,
    createdAt: row.createdAt.toISOString(),
    queuePosition: queued && !(hold && billingEnabled()) ? queuePosition : null,
    queuedAt: queued ? row.queuedAt?.toISOString() ?? null : null,
    runStartedAt: row.runStartedAt?.toISOString() ?? null,
    stoppedAt: row.stoppedAt?.toISOString() ?? null,
    requestedAt: row.requestedAt.toISOString(),
    ...(hold ? { hold, message: heldMessage(uuidToBase62(row.id), hold, planEnded) } : {}),
    ...(planEnded ? { planEnded } : {}),
    ...(landingStepId ? { landingStepId } : {}),
  };
}

/** A sandbox as Settings → Sandboxes lists it (§9): a deleted one included, with its session's title. */
export interface AccountSandboxView extends SandboxView {
  runsForSessionTitle: string | null;
  purgeReason: ManagedSandbox['purgeReason'];
  purgedAt: string | null;
  /** Total core-hours across all runs of this sandbox; populated on paginated reads (`GET /sandboxes/account/page`). */
  coreHours?: number;
}

/** One page of an account's sandboxes (`GET /sandboxes/account/page`, §9). */
export interface AccountSandboxPage {
  items: AccountSandboxView[];
  nextCursor: string | null;
  total: number;
  /** The type the page was narrowed to, on a read that asked for one: a client's proof that the server knew the filter. */
  kind?: ManagedSandboxKind;
}

/** One page of kept sandboxes for agents and the CLI (`GET /runner/sandboxes/page`). */
export interface RunnerSandboxPage {
  items: SandboxView[];
  nextCursor: string | null;
  total: number;
}

/** One line of a sandbox's history (§9). */
export interface SandboxEventView {
  id: string;
  kind: ManagedSandboxEvent['kind'];
  at: string;
  stopReason: ManagedSandboxEvent['stopReason'];
  purgeReason: ManagedSandboxEvent['purgeReason'];
  sessionId: string | null;
  sessionTitle: string | null;
  detail: string | null;
  /** A QUEUE_ENDED line's: how the wait for room ended, and how long the request waited in all. */
  queueOutcome: ManagedSandboxEvent['queueOutcome'];
  waitedMs: number | null;
  /** On a STOPPED line for PLAN_NOT_STARTED, when the team had a plan before and it had ended. */
  planEnded?: true;
}

/**
 * A create's purpose as it is kept: one line, trimmed. Refused when there is none, with what to write. A call from a
 * runner that sends no `purpose` at all is from a release whose sandbox_create has no such input, so that refusal also
 * names the release that has it, as every refusal of an old runner does (§12.13).
 */
function checkedPurpose(given: string | null | undefined, fromRunner: boolean): string {
  const purpose = (given ?? '').replace(/\s+/g, ' ').trim();
  if (!purpose) {
    throw new BadRequestException({
      code: SANDBOX_PURPOSE_REQUIRED,
      message: 'Say what this sandbox is for in `purpose`, in one short sentence, for example "Run the apiserver pg specs for the canary fix".'
        + (fromRunner && (given === undefined || given === null)
          ? ` A runner whose sandbox_create takes no purpose is too old: update this runner to ${SANDBOX_PURPOSE_RELEASE} to create sandboxes.`
          : ''),
    });
  }
  if (purpose.length > SANDBOX_PURPOSE_MAX) {
    throw new BadRequestException({
      code: SANDBOX_PURPOSE_TOO_LONG,
      message: `A sandbox's purpose is one short sentence of at most ${SANDBOX_PURPOSE_MAX} characters; this one has ${purpose.length}.`,
    });
  }
  return purpose;
}

// Not rounded: a CPU that is no number of half cores is admission's to refuse, not to round into one.
const toMillis = (cores: number | undefined) => (cores === undefined ? undefined : cores * 1000);
const toMiB = (gib: number | undefined) => (gib === undefined ? undefined : gib * 1024);

@Injectable()
export class SandboxControl {
  private readonly logger = new Logger('Sandboxes');
  private readonly eligibility: ManagedRunnerEligibility;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null,
    @Optional() @Inject(MANAGED_RUNNER_ELIGIBILITY) rule?: ManagedRunnerEligibility,
  ) {
    this.eligibility = enabledAccountsOnly(rule ?? EVERY_ACCOUNT, prisma);
  }

  /**
   * Whether sandboxes are on and usable in this process: the guards answer 404 while they are not. The runtime exists
   * with the switch off too, for the sweep's stops and purges (sandbox-worker.ts); `enabled` is the switch.
   */
  get available(): boolean {
    return this.runtime?.enabled === true;
  }

  private lifecycle() {
    if (!this.runtime?.enabled) throw new NotFoundException({ code: SANDBOXES_UNAVAILABLE, message: 'This Orbit server has no sandboxes.' });
    return this.runtime.lifecycle;
  }

  /**
   * The types of sandbox this server has turned on, in the order Settings → Sandboxes shows them. macOS is shown only
   * to the account that may create one.
   */
  kinds(accountId: string): ManagedSandboxKind[] {
    const { windows, android, macos } = this.lifecycle().sandbox;
    return ['LINUX', ...(windows?.enabled ? ['WINDOWS' as const] : []), ...(android?.enabled ? ['ANDROID' as const] : []),
      ...(macos?.enabled && macos.ownerAccountId === accountId ? ['MACOS' as const] : [])];
  }

  /**
   * The live session a call names, or null for the owner's own terminal. It must belong to the account, be assigned
   * to the calling runner, and be neither deleted nor completed; anything else is refused 403, and says nothing of
   * whether such a session exists.
   */
  async callingSession(caller: SandboxCaller): Promise<{
    id: string;
    permissionMode: string | null;
    actualPermissionMode: string | null;
    openedBy: string;
    creatorId: string | null;
    requestedById: string | null;
    responsibleId: string | null;
    turns: Array<{ sentById: string | null }>;
  } | null> {
    const named = caller.sessionHeader?.trim();
    if (!named) return null;
    const refused = () =>
      new ForbiddenException({
        code: SANDBOX_SESSION_REFUSED,
        message: 'X-Orbit-Session-Id names no live session of this account that this runner hosts.',
      });
    if (!caller.runnerId) throw refused();
    let id: string;
    try {
      id = toUuid(named);
    } catch {
      throw refused();
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: caller.accountId, assignedRunnerId: caller.runnerId, deletedAt: null, completedAt: null },
      select: { id: true, permissionMode: true, actualPermissionMode: true, openedBy: true, creatorId: true, ...SESSION_ASKER },
    });
    if (!session) throw refused();
    return session;
  }

  private async resolveRunActorId(
    caller: SandboxCaller,
    session: Awaited<ReturnType<SandboxControl['callingSession']>>,
  ): Promise<string | null> {
    if (caller.actorId) return caller.actorId;
    if (session) {
      const fromSession = askerOf(session) ?? session.creatorId;
      if (fromSession) return fromSession;
    }
    if (caller.runnerId) {
      const runner = await this.prisma.runner.findUnique({
        where: { id: caller.runnerId },
        select: { ownerId: true, managedRunner: { select: { assignedToId: true } } },
      });
      if (runner && runner.ownerId !== caller.accountId) return runner.ownerId;
      if (runner?.managedRunner?.assignedToId) return runner.managedRunner.assignedToId;
    }
    const account = await this.prisma.account.findUnique({ where: { id: caller.accountId }, select: { kind: true } });
    return account?.kind === 'PERSONAL' ? caller.accountId : null;
  }

  private refuseInMode(session: { permissionMode: string | null; actualPermissionMode: string | null } | null, doing: 'create' | 'wake' | 'expose' | 'unexpose'): void {
    if (!session) return;
    const mode = [session.permissionMode, session.actualPermissionMode].find((m) => m !== null && REFUSED_MODES.includes(m));
    if (mode === undefined || mode === null) return;
    const name = mode === PermissionMode.PLAN ? 'Plan' : "Don't Ask";
    if (doing === 'expose' || doing === 'unexpose') {
      throw new ForbiddenException({
        code: SANDBOX_REFUSED_IN_MODE,
        message: `A sandbox's port cannot be ${doing}d in ${name} mode, because who can reach the sandbox is not changed there. `
          + 'Leave this mode, or ask the owner to.',
      });
    }
    throw new ForbiddenException({
      code: SANDBOX_REFUSED_IN_MODE,
      message: `A sandbox cannot be ${doing === 'create' ? 'created' : 'woken'} in ${name} mode, because what runs in it is not reviewed. `
        + 'Leave this mode (or ask the owner to), or ask the owner to start the sandbox from their own terminal.',
    });
  }

  private async refuseIneligible(accountId: string): Promise<void> {
    if (await this.eligibility.eligible(accountId)) return;
    const reason = managedRunnerNotEligibleReason();
    throw new ForbiddenException({ code: reason.code, message: reason.message });
  }

  async create(caller: SandboxCaller, dto: SandboxCreateDto): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    this.refuseInMode(session, 'create');
    await this.refuseIneligible(caller.accountId);
    const purpose = checkedPurpose(dto.purpose, caller.runnerId !== null);
    let landingStepId: string | null = null;
    if (session?.openedBy === 'LANDING_VERIFIER') {
      const step = await this.prisma.projectLandingPlanStep.findFirst({
        where: { verifierSessionId: session.id, ownerId: caller.accountId },
        orderBy: { startedAt: 'desc' },
        select: { id: true },
      });
      landingStepId = step?.id ?? null;
    }
    const runActorId = await this.resolveRunActorId(caller, session);
    const row = await lifecycle.create({
      ...(dto.kind && { kind: dto.kind }),
      ...(dto.profile !== undefined && { profile: dto.profile }),
      accountId: caller.accountId,
      runActorId,
      purpose,
      landingStepId,
      createdBySessionId: session?.id ?? null,
      runsForSessionId: session?.id ?? null,
      createdByRunnerId: caller.runnerId,
      imageRef: dto.image,
      cpuMillis: toMillis(dto.cpu),
      memoryMiB: toMiB(dto.memoryGiB),
      diskGiB: dto.diskGiB,
      ttlMinutes: dto.ttlMinutes,
      seed: dto.seed === 'checkout',
    });
    return this.receipt(row);
  }

  /**
   * A session may not reach a landing SHELL step's sandbox (§6.4.1): a candidate's own tests, or another agent of the
   * account, could otherwise change `/work` while the step's check runs (S9 makes a session attribution, not access,
   * for every other sandbox). The runner's own claim and the owner reach it without a session.
   */
  async refuseLandingShellStepSandbox(session: { id: string } | null, accountId: string, sandboxId: string): Promise<void> {
    if (!session) return;
    const row = await this.prisma.managedSandbox.findFirst({
      where: { id: sandboxId, accountId },
      select: { purpose: true, createdBySessionId: true },
    });
    if (row && isLandingShellStepSandbox(row)) {
      throw new ForbiddenException({
        code: SANDBOX_LANDING_STEP_LOCKED,
        message: 'This sandbox runs a landing verification step, and only that step reaches it. It is deleted when the step ends.',
      });
    }
  }

  /**
   * Why a landing SHELL step cannot run in a sandbox for this account now, or null (§6.4.1): the server has no
   * sandboxes, the account is not eligible for managed compute (S18), its owner turned sandboxes off in Settings, or its
   * team's plan has not started.
   * Read at plan time, so a plan that cannot run is refused while the Policy Agent can still revise it.
   */
  async landingStepSandboxRefusal(accountId: string): Promise<{ code: string; message: string } | null> {
    if (!this.runtime?.enabled) return { code: SANDBOXES_UNAVAILABLE, message: 'This Orbit server has no sandboxes.' };
    if (!(await this.eligibility.eligible(accountId))) {
      const reason = managedRunnerNotEligibleReason();
      return { code: reason.code, message: reason.message };
    }
    const account = await this.prisma.account.findUnique({ where: { id: accountId }, select: { ...SANDBOX_SWITCH, kind: true, seats: true, ...BILLED } });
    if (!accountSandboxesEnabled(account)) {
      return { code: SANDBOXES_TURNED_OFF, message: 'The owner turned sandboxes off in Settings.' };
    }
    if (account && planNotStarted(account)) return { code: TEAM_PLAN_NOT_STARTED, message: `No sandbox starts here: ${noPlanReason(planEnded(account))}.` };
    return null;
  }

  /**
   * The sandbox for one claim of a landing SHELL step (§6.4.1): made by no session and running for none, so no
   * session's list, permission mode or `--mine` reaches it, tagged with the step and the claim generation.
   */
  async createLandingShellStepSandbox(input: {
    accountId: string;
    runnerId: string;
    stepId: string;
    stepName: string;
    claimGeneration: string;
    kind?: ShellStepSandboxKind;
    image?: string;
    cpu?: number;
    ttlMinutes: number;
  }): Promise<ManagedSandbox> {
    const lifecycle = this.lifecycle();
    await this.refuseIneligible(input.accountId);
    const step = await this.prisma.projectLandingPlanStep.findFirst({
      where: { id: input.stepId, ownerId: input.accountId },
      select: { candidateId: true },
    });
    const candidate = step
      ? await this.prisma.projectLandingCandidate.findUnique({ where: { id: step.candidateId }, select: { projectId: true } })
      : null;
    const runActorId = (candidate ? await personOfProject(this.prisma, candidate.projectId) : undefined)
      ?? await this.resolveRunActorId({ accountId: input.accountId, runnerId: input.runnerId }, null);
    return lifecycle.create({
      accountId: input.accountId,
      runActorId,
      createdBySessionId: null,
      runsForSessionId: null,
      createdByRunnerId: input.runnerId,
      purpose: landingShellStepSandboxPurpose(input.stepId, input.claimGeneration, input.stepName),
      ...(input.kind ? { kind: input.kind === 'macos' ? 'MACOS' as const : 'WINDOWS' as const } : {}),
      ...(input.image ? { imageRef: input.image } : {}),
      cpuMillis: toMillis(input.cpu),
      ttlMinutes: input.ttlMinutes,
    });
  }

  /** Every sandbox a landing SHELL step's claims made that is not purged yet, oldest first (§6.4.1). */
  async landingShellStepSandboxes(accountId: string, stepId: string): Promise<ManagedSandbox[]> {
    if (!this.runtime?.enabled) return [];
    const rows = await this.prisma.managedSandbox.findMany({
      where: {
        accountId,
        deploymentId: this.runtime.lifecycle.deploymentId,
        createdBySessionId: null,
        purpose: { contains: `[landingStep:${stepId}]` },
        state: { not: 'PURGED' },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.filter(isLandingShellStepSandbox);
  }

  /**
   * Delete a landing SHELL step's sandboxes (§6.4.1): on the step's result, and for an earlier claim's when a new one
   * provisions. Deleted rather than stopped, so a step's sandbox is never kept toward the account's kept limit, where
   * the oldest stopped sandbox — perhaps one the owner wanted — would be recycled. `except` keeps the current one.
   */
  async deleteLandingShellStepSandboxes(accountId: string, stepId: string, except: string | null = null): Promise<string[]> {
    const deleted: string[] = [];
    for (const row of await this.landingShellStepSandboxes(accountId, stepId)) {
      if (row.id === except) continue;
      try {
        await this.lifecycle().delete(accountId, row.id, 'AGENT');
        deleted.push(row.id);
      } catch (error) {
        if (error instanceof NotFoundException) continue;
        throw error;
      }
    }
    return deleted;
  }

  /** Auto-stop every active/queued sandbox linked to a `SANDBOX_SMOKE` landing step (§6.4, §9.4). */
  async stopForLandingStep(
    accountId: string,
    landingStepId: string,
    verifierSessionIds: readonly string[] = [],
  ): Promise<string[]> {
    if (!this.runtime?.lifecycle) return [];
    return this.runtime.lifecycle.stopForLandingStep(accountId, landingStepId, verifierSessionIds);
  }

  async wake(caller: SandboxCaller, sandboxId: string, dto: SandboxWakeDto): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    await this.refuseLandingShellStepSandbox(session, caller.accountId, sandboxId);
    this.refuseInMode(session, 'wake');
    await this.refuseIneligible(caller.accountId);
    const runActorId = await this.resolveRunActorId(caller, session);
    const row = await lifecycle.wake({
      accountId: caller.accountId,
      runActorId,
      sandboxId,
      runsForSessionId: session?.id ?? null,
      cpuMillis: toMillis(dto.cpu),
      memoryMiB: toMiB(dto.memoryGiB),
      ttlMinutes: dto.ttlMinutes,
    });
    return this.receipt(row);
  }

  /** A sandbox with its place in the queue, when it is in it. */
  private async view(row: ManagedSandbox): Promise<SandboxView> {
    const queued = row.state === 'QUEUED';
    const ended = await planEndedFor(this.prisma, row.accountId, queued ? row.allowanceHold : row.stopReason, queued ? new Date() : row.stoppedAt ?? new Date());
    return sandboxView(row, queued ? await this.lifecycle().queuePosition(row) : null, ended);
  }

  /** A create's or a wake's receipt (§16.5): queued at the call, it says so in `message`, with its position. */
  private async receipt(row: ManagedSandbox): Promise<SandboxView> {
    const view = await this.view(row);
    if (row.state !== 'QUEUED' || view.queuePosition === null || view.hold) return view;
    return { ...view, message: queuedReceiptMessage(view.queuePosition) };
  }

  /**
   * The account's kept sandboxes that the reader sees, the calling session's first, each with its worktree mount when it
   * has one. The owner's scoped read includes deleted sandboxes belonging to that session.
   */
  async list(caller: SandboxCaller, reader: WorkReader, runsForSessionId?: string): Promise<SandboxView[]> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    const scoped = runsForSessionId !== undefined;
    const rows = await this.prisma.managedSandbox.findMany({
      where: {
        accountId: caller.accountId,
        deploymentId: lifecycle.deploymentId,
        runsForSessionId,
        ...(scoped ? {} : { OR: [{ state: { not: 'PURGED' } }, recentlyEndedWhere(new Date())] }),
        ...(await this.seen(caller, reader, scoped ? Prisma.sql`c.runs_for_session_id = ${runsForSessionId}::uuid` : KEPT)),
      },
      orderBy: { createdAt: 'desc' },
    });
    const mine = (row: ManagedSandbox) => (session && row.runsForSessionId === session.id ? 0 : 1);
    // Only a sandbox that takes commands has a mount: a stop ends it.
    const mounts = await sandboxMountViews(this.prisma, rows.filter((row) => (EXEC_SANDBOX_STATES as readonly string[]).includes(row.state)).map((row) => row.id), new Date());
    const previews = await this.previewsOf(rows, caller.actorId, session?.id);
    const ended = scoped ? await this.stoppedBySession(rows) : new Set<string>();
    const views = await Promise.all(rows.map((row) => this.view(row)));
    return rows.map((row, index) => ({ row, index })).sort((a, b) => mine(a.row) - mine(b.row) || a.index - b.index).map(({ row, index }) => ({
      ...views[index],
      ...(row.state === 'PURGED' ? { purgedAt: row.purgedAt?.toISOString() ?? null } : {}),
      ...(mounts.has(row.id) ? { mount: mounts.get(row.id) } : {}),
      ...previews(row),
      ...(ended.has(row.id) ? { sessionEnded: true as const } : {}),
    }));
  }

  /** Those of `rows` with a preview whose session was deliberately ended: the owner's wake of one is refused. */
  private async stoppedBySession(rows: ManagedSandbox[]): Promise<Set<string>> {
    const previewed = await this.prisma.managedSandbox.findMany({
      where: { id: { in: rows.map((row) => row.id) }, routes: { some: { revokedAt: null } } },
      select: { id: true, routes: LIVE_ROUTE, runsForSession: { select: SESSION_END_SELECT } },
    });
    return new Set(previewed.filter(sessionStopsSandbox).map((row) => row.id));
  }

  /** The `previews` of each listed sandbox, or nothing while previews are off. */
  private async previewsOf(rows: ManagedSandbox[], actorId?: string | null, sessionId?: string): Promise<(row: ManagedSandbox) => { previews?: SandboxPreviewView[] }> {
    const { previews } = this.lifecycle();
    if (!previews.on) return () => ({});
    const views = await previews.viewsOf(rows, actorId, sessionId);
    return (row) => ({ previews: views.get(row.id) ?? [] });
  }

  /**
   * Paginated, filterable list of the account's kept sandboxes that the reader sees (`GET /runner/sandboxes/page`):
   * calling session's first, then other active/queued, then other stopped (wakeable), then other failed,
   * newest first within each bucket. Mounts and queue positions are read only for the page returned.
   */
  async listPage(
    caller: SandboxCaller,
    reader: WorkReader,
    query: { cursor?: string; limit?: string; query?: string; state?: string; mine?: string },
  ): Promise<RunnerSandboxPage> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    const parsed = parseRunnerSandboxPageQuery(query);
    const sessionId = session?.id ?? null;

    const commonClauses: Prisma.ManagedSandboxWhereInput[] = [
      { accountId: caller.accountId, deploymentId: lifecycle.deploymentId, ...(await this.seen(caller, reader, KEPT)) },
    ];
    const queryWhere = runnerSandboxQueryWhere(parsed.query, parsed.queryIdMatch);
    if (queryWhere) commonClauses.push(queryWhere);

    const countWhere: Prisma.ManagedSandboxWhereInput = {
      AND: [
        ...commonClauses,
        runnerSandboxStateWhere(parsed.state),
        ...(parsed.mine ? [{ runsForSessionId: sessionId }] : []),
      ],
    };

    const [total, page] = await Promise.all([
      this.prisma.managedSandbox.count({ where: countWhere }),
      fetchRunnerSandboxPage(
        async ({ bucket, after, take }) => {
          const bucketWhere = runnerSandboxBucketWhere(bucket, sessionId, parsed.mine, parsed.state);
          if (!bucketWhere) return [];
          const and: Prisma.ManagedSandboxWhereInput[] = [...commonClauses, bucketWhere];
          if (after) {
            and.push({
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            });
          }
          return this.prisma.managedSandbox.findMany({
            where: { AND: and },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
          });
        },
        {
          cursor: parsed.cursor,
          limit: parsed.limit,
          sessionId,
          mine: parsed.mine,
        },
      ),
    ]);

    const rows = page.rows;
    const [mounts, previews, views] = await Promise.all([
      sandboxMountViews(
        this.prisma,
        rows.filter((row) => (EXEC_SANDBOX_STATES as readonly string[]).includes(row.state)).map((row) => row.id),
        new Date(),
      ),
      this.previewsOf(rows, caller.actorId, session?.id),
      Promise.all(rows.map((row) => this.view(row))),
    ]);

    return {
      items: rows.map((row, index) => ({
        ...views[index],
        ...(row.state === 'PURGED' ? { purgedAt: row.purgedAt?.toISOString() ?? null } : {}),
        ...(mounts.has(row.id) ? { mount: mounts.get(row.id) } : {}),
        ...previews(row),
      })),
      nextCursor: page.nextCursor,
      total,
    };
  }

  /**
   * What to add to a `where` of the account's sandboxes here for only those the reader sees: a sandbox goes with the
   * session it works for (auth/work-places.ts). `among` says which are read, over the row `c`, and keeps them to fewer
   * than a query takes: the deleted ones of an account only add up.
   */
  private seen(caller: SandboxCaller, reader: WorkReader, among: Prisma.Sql) {
    return seenAmong(this.prisma, reader, 'managed_sandbox', Prisma.sql`c.account_id = ${caller.accountId}::uuid AND c.deployment_id = ${this.lifecycle().deploymentId} AND ${among}`);
  }

  /** The titles of the account's own sessions among `ids`; one that is gone, or another account's, has none. */
  private async sessionTitles(accountId: string, ids: Array<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map();
    const sessions = await this.prisma.session.findMany({ where: { id: { in: wanted }, ownerId: accountId }, select: { id: true, title: true } });
    return new Map(sessions.map((session) => [session.id, session.title ?? '']));
  }

  /**
   * Settings → Sandboxes' list (§9): every sandbox the account has had on this deployment that the reader sees, newest
   * first, a deleted one included with when and why its storage went, each with the title of the session it runs for.
   */
  async accountList(caller: SandboxCaller, reader: WorkReader): Promise<AccountSandboxView[]> {
    const lifecycle = this.lifecycle();
    const seen = new Set((await this.seen(caller, reader, Prisma.sql`TRUE`)).id?.in);
    const rows = (await this.prisma.managedSandbox.findMany({
      where: { accountId: caller.accountId, deploymentId: lifecycle.deploymentId },
      orderBy: { createdAt: 'desc' },
    })).filter((row) => seesAll(viewerFrom(reader)) || seen.has(row.id));
    const titles = await this.sessionTitles(caller.accountId, rows.map((row) => row.runsForSessionId));
    const views = await Promise.all(rows.map((row) => this.view(row)));
    return rows.map((row, index) => ({
      ...views[index],
      runsForSessionTitle: row.runsForSessionId === null ? null : titles.get(row.runsForSessionId) ?? null,
      purgeReason: row.purgeReason,
      purgedAt: row.purgedAt?.toISOString() ?? null,
    }));
  }

  /**
   * Paginated list of the account's sandboxes that the reader sees, for Settings → Sandboxes (§9):
   * - `scope=active`: only running/starting/stopping/queued sandboxes, plus the count All sandboxes shows;
   * - `month=YYYY-MM`: sandboxes with any run overlapping that UTC month (for By month name resolution);
   * - default (`scope=all`): cursor-paginated in All sandboxes order (active, then ended; newest first
   *   within each), with each row's total core-hours computed from its runs. A sandbox still waiting for its first
   *   run is left out of this list and of `total`.
   *
   * `kind=LINUX|ANDROID|WINDOWS|MACOS` narrows any of the three, and `total`, to one type (S39), and the answer then
   * names it.
   */
  async accountPage(
    caller: SandboxCaller,
    reader: WorkReader,
    query: { cursor?: string; limit?: string; scope?: string; month?: string; kind?: string },
    now = new Date(),
  ): Promise<AccountSandboxPage> {
    const lifecycle = this.lifecycle();
    const parsed = parseAccountSandboxPageQuery(query);
    const baseWhere = { accountId: caller.accountId, deploymentId: lifecycle.deploymentId, ...(parsed.kind ? { kind: parsed.kind } : {}) };
    // One still waiting for its first run (queued, or on its way up) is not history yet: Running and pending shows it,
    // and All sandboxes and its count leave it out until it has run. One that ended without running stays.
    const startedWhere = { ...baseWhere, NOT: { hasRun: false, state: { in: [...SANDBOX_HISTORY_GROUPS[0]] } } };
    const ofKind = parsed.kind ? Prisma.sql`c.kind::text = ${parsed.kind}` : Prisma.sql`TRUE`;
    const started = Prisma.sql`(${ofKind} AND (c.has_run OR c.state::text <> ALL(${[...SANDBOX_HISTORY_GROUPS[0]]})))`;
    const [{ total }] = await this.prisma.$queryRaw<[{ total: number }]>(Prisma.sql`
      SELECT count(*)::int AS total FROM managed_sandbox c
       WHERE c.account_id = ${caller.accountId}::uuid AND c.deployment_id = ${lifecycle.deploymentId} AND ${started}
         AND ${visibleUnderSql(reader, 'managed_sandbox', 'c')}`);

    let rows: ManagedSandbox[];
    let nextCursor: string | null = null;
    if (parsed.month) {
      rows = await this.prisma.managedSandbox.findMany({
        where: {
          ...baseWhere,
          runs: {
            some: {
              startedAt: { lt: parsed.month.end },
              OR: [{ endedAt: null }, { endedAt: { gt: parsed.month.start } }],
            },
          },
          ...(await this.seen(caller, reader, Prisma.sql`EXISTS (SELECT 1 FROM managed_sandbox_run r WHERE r.sandbox_id = c.id
            AND r.started_at < ${parsed.month.end} AND (r.ended_at IS NULL OR r.ended_at > ${parsed.month.start}))`)),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
    } else if (parsed.scope === 'active') {
      rows = await this.prisma.managedSandbox.findMany({
        where: {
          ...baseWhere,
          state: { in: [...SANDBOX_HISTORY_GROUPS[0]] },
          ...(await this.seen(caller, reader, Prisma.sql`c.state::text = ANY(${[...SANDBOX_HISTORY_GROUPS[0]]})`)),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
    } else {
      const page = await fetchGroupedSandboxPage(
        async ({ states, after, take }) =>
          this.prisma.managedSandbox.findMany({
            where: {
              ...startedWhere,
              state: { in: [...states] },
              ...(after
                ? {
                    OR: [
                      { createdAt: { lt: after.createdAt } },
                      { createdAt: after.createdAt, id: { lt: after.id } },
                    ],
                  }
                : {}),
              ...(await this.seen(caller, reader, Prisma.sql`${started} AND c.state::text = ANY(${[...states]})
                ${after ? Prisma.sql`AND (c.created_at, c.id) < (${after.createdAt}, ${after.id}::uuid)` : Prisma.empty}
                ORDER BY c.created_at DESC, c.id DESC LIMIT ${take}`)),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
          }),
        parsed.cursor,
        parsed.limit,
      );
      rows = page.rows;
      nextCursor = page.nextCursor;
    }

    const [titles, views, previews, runs] = await Promise.all([
      this.sessionTitles(caller.accountId, rows.map((row) => row.runsForSessionId)),
      Promise.all(rows.map((row) => this.view(row))),
      this.previewsOf(rows, caller.actorId),
      rows.length === 0
        ? Promise.resolve([])
        : this.prisma.managedSandboxRun.findMany({
            where: { sandboxId: { in: rows.map((row) => row.id) } },
            select: { sandboxId: true, cpu: true, startedAt: true, endedAt: true },
          }),
    ]);
    const hoursById = new Map(sandboxUsage(runs, now).sandboxes.map((share) => [share.sandboxId, share.coreHours]));
    return {
      items: rows.map((row, index) => ({
        ...views[index],
        ...previews(row),
        runsForSessionTitle: row.runsForSessionId === null ? null : titles.get(row.runsForSessionId) ?? null,
        purgeReason: row.purgeReason,
        purgedAt: row.purgedAt?.toISOString() ?? null,
        coreHours: hoursById.get(row.id) ?? 0,
      })),
      nextCursor,
      total,
      ...(parsed.kind ? { kind: parsed.kind } : {}),
    };
  }

  /** One sandbox's history, oldest first (§9). Another account's sandbox is 404, as one that does not exist is. */
  async history(caller: SandboxCaller, sandboxId: string): Promise<SandboxEventView[]> {
    const lifecycle = this.lifecycle();
    const row = await this.prisma.managedSandbox.findFirst({
      where: { id: sandboxId, accountId: caller.accountId, deploymentId: lifecycle.deploymentId },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('sandbox not found');
    const events = await this.prisma.managedSandboxEvent.findMany({ where: { sandboxId: row.id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
    const titles = await this.sessionTitles(caller.accountId, events.map((event) => event.sessionId));
    return Promise.all(events.map(async (event) => ({
      id: event.id,
      kind: event.kind,
      at: event.at.toISOString(),
      stopReason: event.stopReason,
      purgeReason: event.purgeReason,
      sessionId: event.sessionId,
      sessionTitle: event.sessionId === null ? null : titles.get(event.sessionId) ?? null,
      detail: event.detail,
      queueOutcome: event.queueOutcome,
      waitedMs: event.waitedMs,
      ...(await planEndedFor(this.prisma, caller.accountId, event.stopReason, event.at) ? { planEnded: true as const } : {}),
    })));
  }

  /**
   * The account's core-hours, per month and per sandbox, from its sandboxes' recorded runs (§9, sandbox-usage.ts), its
   * days and months those of `timeZone`.
   */
  async usage(caller: SandboxCaller, now = new Date(), timeZone = 'UTC'): Promise<SandboxUsage> {
    const { runs, serviceRuns } = await this.usageRuns(caller);
    return sandboxUsage(runs, now, timeZone, serviceRuns);
  }

  /** The owner's own read, for Settings → Sandboxes: the same, with the types turned on here and each type's months (S39). */
  async ownerUsage(caller: SandboxCaller, now = new Date(), timeZone = 'UTC'): Promise<SandboxUsage & { kinds: ManagedSandboxKind[]; byKind: SandboxUsageByKind }> {
    const { runs, serviceRuns } = await this.usageRuns(caller);
    return {
      ...sandboxUsage(runs, now, timeZone, serviceRuns),
      kinds: this.kinds(caller.accountId),
      byKind: sandboxUsageByKind(runs, now, timeZone),
    };
  }

  private async usageRuns(caller: SandboxCaller) {
    const lifecycle = this.lifecycle();
    const runs = await this.prisma.managedSandboxRun.findMany({
      where: { sandbox: { accountId: caller.accountId, deploymentId: lifecycle.deploymentId } },
      select: { sandboxId: true, cpu: true, startedAt: true, endedAt: true, sandbox: { select: { kind: true } } },
    });
    const serviceRuns = await this.prisma.managedServiceRun.findMany({
      where: { service: { accountId: caller.accountId, deploymentId: lifecycle.deploymentId } },
      select: { serviceId: true, cpu: true, startedAt: true, endedAt: true },
    });
    return { runs: runs.map(({ sandbox, ...run }) => ({ ...run, kind: sandbox.kind })), serviceRuns };
  }

  /** Admin → Users: every account's core-hours this UTC month, from the runs that overlap it (§9, sandbox-usage.ts). */
  async monthUsageByAccount(now = new Date()) {
    const lifecycle = this.lifecycle();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const runs = await this.prisma.managedSandboxRun.findMany({
      where: { sandbox: { deploymentId: lifecycle.deploymentId }, OR: [{ endedAt: null }, { endedAt: { gt: monthStart } }] },
      select: { sandboxId: true, cpu: true, startedAt: true, endedAt: true, sandbox: { select: { accountId: true } } },
    });
    const serviceRuns = await this.prisma.managedServiceRun.findMany({
      where: { service: { deploymentId: lifecycle.deploymentId }, OR: [{ endedAt: null }, { endedAt: { gt: monthStart } }] },
      select: { cpu: true, startedAt: true, endedAt: true, service: { select: { accountId: true } } },
    });
    return sandboxMonthUsageByAccount([
      ...runs.map(({ sandbox, ...run }) => ({ ...run, accountId: sandbox.accountId })),
      ...serviceRuns.map(({ service, ...run }) => ({ ...run, accountId: service.accountId })),
    ], now);
  }

  /**
   * The account's owner turned sandboxes off in Settings (§3): every sandbox of the account still running or on its
   * way stops, TURNED_OFF_IN_SETTINGS, its storage kept as after any stop. Called once the preference is committed.
   * The list is read under the account's lock, so a create that was admitted before the switch was written has
   * committed and is in it. The sweep stops the same sandboxes each minute (sandbox-sweep.ts), so a stop this call
   * could not make is made there, and a failure here is logged, never the setting's own failure: it is saved. With no
   * sandbox runtime in this process there is nothing to stop. The ids stopped.
   */
  async accountTurnedOff(accountId: string): Promise<string[]> {
    const lifecycle = this.runtime?.lifecycle;
    if (!lifecycle) return [];
    const stopped: string[] = [];
    try {
      const rows = await inSandboxAccount(this.prisma, accountId, (tx) =>
        tx.managedSandbox.findMany({ where: { accountId, deploymentId: lifecycle.deploymentId, OR: [{ state: { in: TURN_OFF_STOPS } }, { kind: { in: ['ANDROID', 'WINDOWS', 'MACOS'] }, state: 'STOPPING', stopReason: null }] }, select: { id: true } }));
      for (const { id } of rows) {
        await lifecycle.stop(accountId, id, 'TURNED_OFF_IN_SETTINGS');
        stopped.push(id);
      }
    } catch (error) {
      this.logger.error(`account ${accountId} turned sandboxes off, and not every sandbox was stopped; the sweep stops the rest within a minute: ${(error as Error).message}`);
    }
    return stopped;
  }

  /** More time for this run, never past 8 hours from its start (§6): refused, not clamped (sandbox-lifecycle.ts). */
  async extend(caller: SandboxCaller, sandboxId: string, dto: SandboxExtendDto): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    await this.refuseLandingShellStepSandbox(session, caller.accountId, sandboxId);
    await this.refuseIneligible(caller.accountId);
    return this.view(await lifecycle.extend(caller.accountId, sandboxId, dto.minutes));
  }

  /** An HTTPS preview of one of its ports (sandbox-preview.ts). At the runner door, `public` only asks the owner; at the owner's LOGIN door, `public` grants directly. */
  async expose(caller: SandboxCaller, sandboxId: string, dto: SandboxExposeDto, ownerDirectPublic = false): Promise<{ preview: SandboxPreviewView }> {
    const { previews } = this.lifecycle();
    const session = await this.callingSession(caller);
    await this.refuseLandingShellStepSandbox(session, caller.accountId, sandboxId);
    this.refuseInMode(session, 'expose');
    await this.refuseIneligible(caller.accountId);
    return {
      preview: await previews.expose({
        accountId: caller.accountId,
        actorId: caller.actorId,
        sandboxId,
        sessionId: session?.id ?? null,
        fromRunner: caller.runnerId !== null,
        port: dto.port,
        visibility: dto.visibility,
        ownerDirectPublic,
        publicMinutes: dto.publicMinutes,
        command: dto.command,
        cwd: dto.cwd,
      }),
    };
  }

  /** Takes a port's preview away, whichever switch is off: closing one is always allowed. */
  async unexpose(caller: SandboxCaller, sandboxId: string, dto: SandboxUnexposeDto): Promise<{ sandboxId: string; port: number; unexposed: true }> {
    const { previews } = this.lifecycle();
    const session = await this.callingSession(caller);
    await this.refuseLandingShellStepSandbox(session, caller.accountId, sandboxId);
    this.refuseInMode(session, 'unexpose');
    return previews.unexpose({ accountId: caller.accountId, sandboxId, port: dto.port });
  }

  async stop(caller: SandboxCaller, sandboxId: string): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    await this.refuseLandingShellStepSandbox(session, caller.accountId, sandboxId);
    const row = await lifecycle.stop(caller.accountId, sandboxId, session ? 'AGENT' : 'OWNER');
    const view = await this.view(row);
    if (row.state === 'CANCELLED') {
      return {
        ...view,
        message: 'This sandbox was cancelled before its first run: nothing is kept and it cannot be woken.',
      };
    }
    return view;
  }

  async delete(caller: SandboxCaller, sandboxId: string): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    await this.refuseLandingShellStepSandbox(session, caller.accountId, sandboxId);
    return this.view(await lifecycle.delete(caller.accountId, sandboxId, session ? 'AGENT' : 'OWNER'));
  }

  /** The seed moved a byte (§6, T16): SEEDING's stall allowance starts again. */
  async seedProgress(caller: SandboxCaller, sandboxId: string): Promise<void> {
    await this.seedingSandbox(caller, sandboxId);
    await this.lifecycle().seedProgress(caller.accountId, sandboxId);
  }

  /** The seed is in, or failed with `failure` (§6, T16): RUNNING either way, the failure recorded and the session told. */
  async seedEnded(caller: SandboxCaller, sandboxId: string, dto: SandboxSeedEndDto): Promise<SandboxView> {
    await this.seedingSandbox(caller, sandboxId);
    return this.view(await this.lifecycle().seedEnded(caller.accountId, sandboxId, dto.failure ?? null));
  }

  /**
   * The seed is the checkout of the session the sandbox runs for, copied by the runner hosting it (§7.1): only that
   * session, through that runner, reports it. Another session of the account is refused 403, another account's
   * sandbox is 404.
   */
  private async seedingSandbox(caller: SandboxCaller, sandboxId: string): Promise<void> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    const row = await this.prisma.managedSandbox.findFirst({
      where: { id: sandboxId, accountId: caller.accountId, deploymentId: lifecycle.deploymentId },
      select: { runsForSessionId: true, kind: true },
    });
    if (!row) throw new NotFoundException('sandbox not found');
    if (row.kind === 'ANDROID') throw new BadRequestException({ code: 'SANDBOX_ANDROID_ACTION_UNSUPPORTED', operation: 'seed', message: 'Checkout seeding requires a Linux sandbox. Install the APK with adb.' });
    if (!session || row.runsForSessionId !== session.id) {
      throw new ForbiddenException({ code: SANDBOX_SEED_REFUSED, message: 'Only the session this sandbox runs for seeds it.' });
    }
  }
}

export const SANDBOX_SEED_REFUSED = 'SANDBOX_SEED_REFUSED';

/** How a seed ended: `failure` null (or absent) when the checkout is in. */
export class SandboxSeedEndDto {
  @IsOptional() @IsString() @MaxLength(4000) failure?: string | null;
}
