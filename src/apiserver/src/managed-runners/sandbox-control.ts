import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { ManagedSandbox } from '@prisma/client';
import { PermissionMode, toUuid } from '@orbit/shared';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { PrismaService } from '../prisma/prisma.service';
import {
  EVERY_ACCOUNT,
  enabledAccountsOnly,
  MANAGED_RUNNER_ELIGIBILITY,
  managedRunnerNotEligibleReason,
  type ManagedRunnerEligibility,
} from './managed-runner-eligibility';
import { SANDBOX_TTL_MAX_MINUTES } from './sandbox-lifecycle';
import { SANDBOX_RUNTIME, type SandboxRuntime } from './sandbox-worker';

/**
 * The sandbox control routes' one rule set (docs/sandbox-design.md §7.1, §8 "Auth"), shared by the runner's door
 * (`/runner/sandboxes`, the runner credential) and the owner's (`/sandboxes`, the web login). The doors only say who
 * is asking; everything below is the same for both:
 *
 *   - the account is the boundary (S9): every read and write is by `accountId`, and another account's sandbox is
 *     404 on every route, as a sandbox that does not exist is;
 *   - a call that names a session must name a LIVE session of the account assigned to the calling runner, else 403;
 *     one that names none is the owner's own terminal (S17) and runs for no session;
 *   - create and wake are refused in Plan and Don't Ask, from the stricter of `permissionMode` and
 *     `actualPermissionMode` of the named session, whichever way the call arrived (tool, CLI or a direct call). Best
 *     effort by design: a call that drops the header is the owner's path (S17);
 *   - create, wake and extend ask the managed runners' eligibility rule (S18), disabled accounts excluded.
 */

export const SANDBOX_REFUSED_IN_MODE = 'SANDBOX_REFUSED_IN_MODE';
export const SANDBOX_SESSION_REFUSED = 'SANDBOX_SESSION_REFUSED';
export const SANDBOX_NOT_RUNNING = 'SANDBOX_NOT_RUNNING';
export const SANDBOX_TTL_OVER_MAX = 'SANDBOX_TTL_OVER_MAX';
export const SANDBOXES_UNAVAILABLE = 'SANDBOXES_UNAVAILABLE';

/** The modes a session cannot make or wake a sandbox in: what runs in one is not reviewable there (S4). */
const REFUSED_MODES: readonly string[] = [PermissionMode.PLAN, PermissionMode.DONT_ASK];

export class SandboxCreateDto {
  @IsOptional() @IsString() @MaxLength(512) image?: string;
  /** Cores, fractions allowed: 0.5 is 500 millicores. */
  @IsOptional() @IsNumber() @Min(0.001) @Max(1000) cpu?: number;
  @IsOptional() @IsNumber() @Min(0.001) @Max(10_000) memoryGiB?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10_000) diskGiB?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100_000) ttlMinutes?: number;
  @IsOptional() @IsIn(['checkout', 'none']) seed?: 'checkout' | 'none';
}

export class SandboxWakeDto {
  @IsOptional() @IsInt() @Min(1) @Max(100_000) ttlMinutes?: number;
  @IsOptional() @IsNumber() @Min(0.001) @Max(1000) cpu?: number;
  @IsOptional() @IsNumber() @Min(0.001) @Max(10_000) memoryGiB?: number;
}

export class SandboxExtendDto {
  @IsInt() @Min(1) @Max(100_000) minutes!: number;
}

/** Who is asking: the account, and for the runner's door the runner and the session header it carried. */
export interface SandboxCaller {
  accountId: string;
  /** The calling runner; null at the owner's web door. */
  runnerId: string | null;
  /** `X-Orbit-Session-Id`, unread. Only the runner's door has one. */
  sessionHeader?: string;
}

/** A sandbox as the routes answer it (ids are encoded for the wire by the response layer). */
export interface SandboxView {
  id: string;
  state: ManagedSandbox['state'];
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
  diskUsedBytes: string | null;
  failure: string | null;
  seedFailure: string | null;
  createdAt: string;
}

export function sandboxView(row: ManagedSandbox): SandboxView {
  return {
    id: row.id,
    state: row.state,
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
  };
}

const toMillis = (cores: number | undefined) => (cores === undefined ? undefined : Math.round(cores * 1000));
const toMiB = (gib: number | undefined) => (gib === undefined ? undefined : Math.round(gib * 1024));

@Injectable()
export class SandboxControl {
  private readonly eligibility: ManagedRunnerEligibility;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null,
    @Optional() @Inject(MANAGED_RUNNER_ELIGIBILITY) rule?: ManagedRunnerEligibility,
  ) {
    this.eligibility = enabledAccountsOnly(rule ?? EVERY_ACCOUNT, prisma);
  }

  /** Whether sandboxes are on and usable in this process: the guards answer 404 while they are not. */
  get available(): boolean {
    return this.runtime !== null;
  }

  private lifecycle() {
    if (!this.runtime) throw new NotFoundException({ code: SANDBOXES_UNAVAILABLE, message: 'This Orbit server has no sandboxes.' });
    return this.runtime.lifecycle;
  }

  /**
   * The live session a call names, or null for the owner's own terminal. It must belong to the account, be assigned
   * to the calling runner, and be neither deleted nor completed; anything else is refused 403, and says nothing of
   * whether such a session exists.
   */
  async callingSession(caller: SandboxCaller): Promise<{ id: string; permissionMode: string | null; actualPermissionMode: string | null } | null> {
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
      select: { id: true, permissionMode: true, actualPermissionMode: true },
    });
    if (!session) throw refused();
    return session;
  }

  private refuseInMode(session: { permissionMode: string | null; actualPermissionMode: string | null } | null, doing: 'create' | 'wake'): void {
    if (!session) return;
    const mode = [session.permissionMode, session.actualPermissionMode].find((m) => m !== null && REFUSED_MODES.includes(m));
    if (mode === undefined || mode === null) return;
    const name = mode === PermissionMode.PLAN ? 'Plan' : "Don't Ask";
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
    const row = await lifecycle.create({
      accountId: caller.accountId,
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
    return sandboxView(row);
  }

  async wake(caller: SandboxCaller, sandboxId: string, dto: SandboxWakeDto): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    this.refuseInMode(session, 'wake');
    await this.refuseIneligible(caller.accountId);
    const row = await lifecycle.wake({
      accountId: caller.accountId,
      sandboxId,
      runsForSessionId: session?.id ?? null,
      cpuMillis: toMillis(dto.cpu),
      memoryMiB: toMiB(dto.memoryGiB),
      ttlMinutes: dto.ttlMinutes,
    });
    return sandboxView(row);
  }

  /** The account's sandboxes, running and stopped, the calling session's first; a purged one is gone. */
  async list(caller: SandboxCaller): Promise<SandboxView[]> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    const rows = await this.prisma.managedSandbox.findMany({
      where: { accountId: caller.accountId, deploymentId: lifecycle.deploymentId, state: { not: 'PURGED' } },
      orderBy: { createdAt: 'desc' },
    });
    const mine = (row: ManagedSandbox) => (session && row.runsForSessionId === session.id ? 0 : 1);
    return rows.map((row, index) => ({ row, index })).sort((a, b) => mine(a.row) - mine(b.row) || a.index - b.index).map(({ row }) => sandboxView(row));
  }

  /** More time for this run, never past 8 hours from its start (§6): refused, not clamped. */
  async extend(caller: SandboxCaller, sandboxId: string, dto: SandboxExtendDto): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    await this.callingSession(caller);
    await this.refuseIneligible(caller.accountId);
    const row = await this.prisma.managedSandbox.findFirst({
      where: { id: sandboxId, accountId: caller.accountId, deploymentId: lifecycle.deploymentId },
    });
    if (!row) throw new NotFoundException('sandbox not found');
    if ((row.state !== 'RUNNING' && row.state !== 'SEEDING') || !row.runStartedAt || !row.stopsAt) {
      throw new ConflictException({ code: SANDBOX_NOT_RUNNING, message: 'Only a running sandbox can be extended.', state: row.state });
    }
    const latest = new Date(row.runStartedAt.getTime() + SANDBOX_TTL_MAX_MINUTES * 60_000);
    const stopsAt = new Date(row.stopsAt.getTime() + dto.minutes * 60_000);
    if (stopsAt > latest) {
      throw new ConflictException({
        code: SANDBOX_TTL_OVER_MAX,
        message: `A run lasts at most ${SANDBOX_TTL_MAX_MINUTES / 60} hours from its start. This one can be extended until ${latest.toISOString()}.`,
        latest: latest.toISOString(),
      });
    }
    const { count } = await this.prisma.managedSandbox.updateMany({
      where: { id: row.id, state: row.state, stopsAt: row.stopsAt },
      data: { stopsAt, ttlMinutes: row.ttlMinutes + dto.minutes },
    });
    if (count === 0) throw new ConflictException({ code: SANDBOX_NOT_RUNNING, message: 'The sandbox changed while it was being extended. Try again.' });
    return sandboxView(await this.prisma.managedSandbox.findFirstOrThrow({ where: { id: row.id } }));
  }

  async stop(caller: SandboxCaller, sandboxId: string): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    return sandboxView(await lifecycle.stop(caller.accountId, sandboxId, session ? 'AGENT' : 'OWNER'));
  }

  async delete(caller: SandboxCaller, sandboxId: string): Promise<SandboxView> {
    const lifecycle = this.lifecycle();
    const session = await this.callingSession(caller);
    return sandboxView(await lifecycle.delete(caller.accountId, sandboxId, session ? 'AGENT' : 'OWNER'));
  }

  /** The seed moved a byte (§6, T16): SEEDING's stall allowance starts again. */
  async seedProgress(caller: SandboxCaller, sandboxId: string): Promise<void> {
    await this.seedingSandbox(caller, sandboxId);
    await this.lifecycle().seedProgress(caller.accountId, sandboxId);
  }

  /** The seed is in, or failed with `failure` (§6, T16): RUNNING either way, the failure recorded and the session told. */
  async seedEnded(caller: SandboxCaller, sandboxId: string, dto: SandboxSeedEndDto): Promise<SandboxView> {
    await this.seedingSandbox(caller, sandboxId);
    return sandboxView(await this.lifecycle().seedEnded(caller.accountId, sandboxId, dto.failure ?? null));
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
      select: { runsForSessionId: true },
    });
    if (!row) throw new NotFoundException('sandbox not found');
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
