import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Put,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { ManagedRunnerSizeDto, ManagedRunnerVmShapeDto } from './dto';
import { capacityBudget, computeShare, growStorageShare, readReservation, reserveShapeChange, storageText, syncCapacityPool } from './managed-runner-capacity';
import { ManagedRunnerEnabledGuard } from './managed-runner-gate';
import type { AnyManagedRunnerProfile } from './managed-runner-profile';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from './managed-runner-runtime';
import {
  checkManagedRunnerSize,
  effectiveDefaultSize,
  MANAGED_RUNNER_SIZE_MAX,
  pendingResize,
  profileDefaultSize,
  profileMinimumSize,
  runnerVolumeBytes,
  sizedProfile,
  withCloudMachineTier,
  type CloudMachineTier,
  type ManagedRunnerSizeAmounts,
} from './managed-runner-size';
import { managedRunnerResizeHold } from './managed-runner-sleep';
import { coresText } from './sandbox-sizes';
import { managedRunnerResize, managedRunnerRoomWait, managedRunnerUnavailableReason } from './managed-runner-status';
import { ManagedRunnerService } from './managed-runner.service';
import type { ManagedRunnerReason, ManagedRunnerResize } from '@orbit/shared';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';

/** The Activity row of a Cloud Runner size set or cleared: the administrator's, with the size before and after. */
export const MANAGED_RUNNER_SIZE_ACTIVITY = 'managed_runner.size';

/** What GET, PUT and DELETE answer: the account's own size (null: the profile's), with the bounds a new one is held to. */
export interface ManagedRunnerSizeAnswer {
  userId: string;
  /** Whether the account has a Cloud Runner a size can be stored on. */
  hasCloudRunner: boolean;
  size: (ManagedRunnerSizeAmounts & { sizeSetBy: string; sizeSetAt: Date }) | null;
  /** While the account's Cloud Runner waits for room — its size does not fit the cluster or the environment now — the
   *  notice its owner reads (managed-runner-status.ts `managedRunnerRoomWait`); null otherwise. */
  waitingForCapacity: ManagedRunnerReason | null;
  /** While the account's running Cloud Runner is still at another size than its stored one, what it is restarted at and
   *  what it waits for, in the sentence its owner reads (managed-runner-status.ts `managedRunnerResize`); null
   *  otherwise. */
  resize: ManagedRunnerResize | null;
  default: ManagedRunnerSizeAmounts;
  minimum: ManagedRunnerSizeAmounts;
  maximum: ManagedRunnerSizeAmounts;
}

const SIZE_SELECT = {
  id: true, ownerId: true, teamShared: true, assignedToId: true, seat: true,
  sizeCpuMillis: true, sizeMemoryMiB: true, sizeSetBy: true, sizeSetAt: true, managementState: true, lastError: true,
  // What says whether a resize waits, and what for.
  desiredState: true, imageRollTo: true, reservation: true, runnerId: true, generation: true, podUid: true,
} as const;
type SizeRow = Prisma.ManagedRunnerGetPayload<{ select: typeof SIZE_SELECT }> & { planTier?: CloudMachineTier | null };

/**
 * An administrator's setting of one account's Cloud Runner size (managed-runner-size.ts): read it with the profile's
 * default, set it, clear it back to the default. Stored on the account's managed_runner mapping, so an account without
 * one is refused a size. Only stored here, and the manager woken: it recreates a running runner at its new size once
 * its work is done (ManagedRunnerManager.resizeWhenIdle), and an asleep one wakes at it. The guards are the volume switch's
 * (managed-runner-admin.controller.ts): off, 404 MANAGED_RUNNER_DISABLED; on, an administrator only, and no personal
 * access token. A refused size is a 400 naming every problem, and nothing is read or written.
 *
 * Its data volume follows its cores (managed-runner-size.ts `runnerVolumeBytes`). A size whose volume is larger than the
 * one the runner holds takes the difference from the storage pool in the same transaction that stores the size
 * (managed-runner-capacity.ts `growStorageShare`), and the manager grows the volume before the next instance mounts it.
 * When the pool has no room for it, the size is refused (409, saying so) and nothing is written: a size is never
 * stored that the runner's volume cannot follow. A smaller size keeps the volume, and its share, as they are.
 *
 * The VM shape (`cloud-runner-vm-shape`) is switched on a runner that has a mapping. An account with none yet, as one an
 * administrator created and that has not signed in, is given one in the VM shape (ManagedRunnerService.createVmMapping),
 * so that its first start is a VM start.
 */
@UseGuards(JwtAuthGuard, ManagedRunnerEnabledGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/users')
export class ManagedRunnerSizeAdminController {
  private readonly log = new Logger(ManagedRunnerSizeAdminController.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MANAGED_RUNNER_RUNTIME) private readonly runtime: ManagedRunnerRuntime | null,
    private readonly managedRunners: ManagedRunnerService,
  ) {}

  @Get(':id/cloud-runner-size')
  @ReadsNeither()
  async read(@Param('id', PublicIdPipe) userId: string): Promise<ManagedRunnerSizeAnswer> {
    const profile = this.profile();
    await this.account(userId);
    const found = await this.prisma.managedRunner.findFirst({ where: { ownerId: userId, deletedAt: null }, select: SIZE_SELECT });
    const row = found ? await withCloudMachineTier(this.prisma, found) : null;
    return answer(userId, row, profile, await this.resize(row, profile));
  }

  @Put(':id/cloud-runner-size')
  @Reads('actorId')
  async set(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) userId: string, @Body() dto: ManagedRunnerSizeDto): Promise<ManagedRunnerSizeAnswer> {
    const profile = this.profile();
    const checked = checkManagedRunnerSize(dto, profileMinimumSize(profile));
    if ('problems' in checked) throw new BadRequestException(checked.problems.join(' '));
    return this.write(admin.actorId, userId, checked.size, profile);
  }

  @Delete(':id/cloud-runner-size')
  @Reads('actorId')
  clear(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) userId: string): Promise<ManagedRunnerSizeAnswer> {
    return this.write(admin.actorId, userId, null, this.profile());
  }

  @Put(':id/cloud-runner-vm-shape')
  @Reads('actorId')
  async setVmShape(@CurrentUser() admin: AuthUser, @Param('id', PublicIdPipe) userId: string, @Body() dto: ManagedRunnerVmShapeDto): Promise<{ vmShape: boolean }> {
    const enabled = dto?.enabled;
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    const profile = this.profile();
    if (profile.backend === 'docker' || (enabled && !profile.runner.vm?.enabled)) throw new ConflictException('VM runners are disabled in this environment.');
    const email = await this.account(userId);
    // An account with no runner yet gets one now, made in the VM shape, so its first start is a VM start. A sign-in that
    // made a runc one first is switched below like any other.
    if (enabled && !(await this.prisma.managedRunner.findFirst({ where: { ownerId: userId }, select: { id: true } }))) {
      const made = await this.managedRunners.createVmMapping(userId);
      if (made.vmShape) {
        await this.prisma.activity.create({ data: {
          actorId: admin.actorId, type: 'managed_runner.vm_shape', credentialKind: 'LOGIN',
          payload: { userId, email, mappingId: made.id, before: null, after: true },
        } });
        return { vmShape: true };
      }
    }
    await withTransactionRetry(this.prisma, async tx => {
      await tx.$queryRaw`SELECT id FROM managed_runner WHERE owner_id = ${userId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const row = await tx.managedRunner.findFirst({ where: { ownerId: userId, deletedAt: null } });
      if (!row || row.backend !== 'kubernetes' || row.clusterKey !== profile.clusterKey || row.namespace !== profile.kubernetes.namespace) {
        throw new ConflictException('This account has no Cloud Runner in this environment.');
      }
      if (row.vmShape === enabled) return;
      // Do not change the selection while a generation's immutable credentials or Pod may be under creation.
      const held = readReservation(row.reservation);
      if (row.managementState !== 'READY' && row.managementState !== 'SLEEPING'
          && !(['REQUESTED', 'WAITING_CAPACITY'].includes(row.managementState) && !held?.compute && !row.podUid)) {
        throw new ConflictException('The Cloud Runner must be ready or asleep before its VM shape can be changed.');
      }
      const pool = await syncCapacityPool(tx, row, capacityBudget(profile));
      const wanted = computeShare(sizedProfile(profile, row), enabled);
      const reserved = await reserveShapeChange(tx, held?.pool ?? pool.id, held, wanted);
      if (!reserved) throw new ConflictException('There is no capacity for the requested Cloud Runner shape.');
      await tx.managedRunner.update({
        where: { id: row.id },
        data: {
          vmShape: enabled,
          ...(row.managementState === 'WAITING_CAPACITY' ? { nextAttemptAt: null, capacityRevision: null } : {}),
          ...(reserved.reservation ? { reservation: reserved.reservation as unknown as Prisma.InputJsonValue } : {}),
          revision: { increment: 1 },
        },
      });
      await tx.activity.create({ data: {
        actorId: admin.actorId, type: 'managed_runner.vm_shape', credentialKind: 'LOGIN',
        payload: { userId, email, mappingId: row.id, before: row.vmShape, after: enabled },
      } });
    }, loggedRetry(this.log, 'managedRunners.vmShape'));
    if (this.runtime?.available) this.runtime.worker.kick();
    return { vmShape: enabled };
  }

  private async write(adminId: string, userId: string, size: ManagedRunnerSizeAmounts | null, profile: AnyManagedRunnerProfile) {
    const email = await this.account(userId);
    const now = new Date();
    const row = await withTransactionRetry(this.prisma, async (tx) => {
      // The row is locked first: its storage share may be raised below, and no manager writes it meanwhile.
      await tx.$queryRaw`SELECT id FROM managed_runner WHERE owner_id = ${userId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const before = await tx.managedRunner.findFirst({ where: { ownerId: userId, deletedAt: null }, select: SIZE_SELECT });
      if (!before) throw new ConflictException('This account has no Cloud Runner yet, so it has no size to set. It gets one when it first uses Orbit Cloud.');
      const data = size
        ? { sizeCpuMillis: size.cpuMillis, sizeMemoryMiB: size.memoryMiB, sizeSetBy: adminId, sizeSetAt: now }
        : { sizeCpuMillis: null, sizeMemoryMiB: null, sizeSetBy: null, sizeSetAt: null };
      const targetRow = await withCloudMachineTier(tx, { ...before, ...data }, now);
      // Its data volume follows its cores: a larger one takes the extra storage from the pool here, or the size is refused.
      // One holding no storage yet has its volume made at its size when it is admitted.
      const held = readReservation(before.reservation);
      const volume = held?.storage ? runnerVolumeBytes(profile, targetRow) : 0;
      const asked = held?.storage ? await growStorageShare(tx, held, volume, now) : null;
      if (asked && 'refused' in asked) {
        throw new ConflictException(
          `There is no room in the storage pool to grow this Cloud Runner's data volume from ${storageText(asked.refused.from)} to `
            + `${storageText(volume)}, which a size of ${size ? coresText(size.cpuMillis) : 'the default'} needs, so its size was not changed. `
            + 'Choose a size with fewer cores, or have an operator add room to the pool.',
        );
      }
      const growth = asked && 'grown' in asked ? asked : null;
      // A predicate write of its own columns; the revision still moves, so a manager acting on what it read before is
      // told the row changed.
      const { count } = await tx.managedRunner.updateMany({
        where: { id: before.id, deletedAt: null },
        data: { ...data, ...(growth ? { reservation: growth.grown as unknown as Prisma.InputJsonValue } : {}), revision: { increment: 1 } },
      });
      if (count === 0) throw new ConflictException('This account\'s Cloud Runner was removed while its size was being saved, so nothing was written.');
      if (growth) {
        this.log.warn(`managed runner ${before.id}: its data volume's share grown from ${storageText(growth.from)} to ${storageText(volume)} for its new size`);
      }
      await tx.activity.create({
        data: {
          actorId: adminId,
          type: MANAGED_RUNNER_SIZE_ACTIVITY,
          payload: { userId, email, mappingId: before.id, before: amountsOf(before), after: size } as unknown as Prisma.InputJsonValue,
          credentialKind: 'LOGIN',
          createdAt: now,
        },
      });
      return { ...targetRow, ...(growth ? { reservation: growth.grown as unknown as Prisma.JsonValue } : {}) };
    }, loggedRetry(this.log, 'managedRunners.size'));
    if (this.runtime?.available) this.runtime.worker.kick();
    return answer(userId, row, profile, await this.resize(row, profile));
  }

  /** The resize the owner's status says (ManagedRunnerService.status), counted the same way; null when none waits. */
  private async resize(row: SizeRow | null, profile: AnyManagedRunnerProfile): Promise<ManagedRunnerResize | null> {
    if (!row) return null;
    const standard = profileDefaultSize(profile);
    const hold = row.managementState === 'READY' && pendingResize(standard, row)
      ? await managedRunnerResizeHold(this.prisma, row, new Date(), profile.lifecycle.heartbeatFreshSeconds * 1000)
      : undefined;
    return managedRunnerResize(row, standard, hold) ?? null;
  }

  /** The profile the bounds come from; without one, no size can be checked. */
  private profile(): AnyManagedRunnerProfile {
    if (!this.runtime?.available) throw new ServiceUnavailableException(managedRunnerUnavailableReason());
    return this.runtime.profile;
  }

  /** The account's email, or 404. */
  private async account(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user) throw new NotFoundException('user not found');
    return user.email;
  }
}

function amountsOf(row: SizeRow): ManagedRunnerSizeAmounts | null {
  return row.sizeCpuMillis !== null && row.sizeMemoryMiB !== null ? { cpuMillis: row.sizeCpuMillis, memoryMiB: row.sizeMemoryMiB } : null;
}

function answer(userId: string, row: SizeRow | null, profile: AnyManagedRunnerProfile, resize: ManagedRunnerResize | null): ManagedRunnerSizeAnswer {
  const amounts = row ? amountsOf(row) : null;
  return {
    userId,
    hasCloudRunner: row !== null,
    size: amounts && row?.sizeSetBy && row.sizeSetAt ? { ...amounts, sizeSetBy: row.sizeSetBy, sizeSetAt: row.sizeSetAt } : null,
    waitingForCapacity: row ? managedRunnerRoomWait(row) : null,
    resize,
    default: effectiveDefaultSize(profile, row?.planTier),
    minimum: profileMinimumSize(profile),
    maximum: MANAGED_RUNNER_SIZE_MAX,
  };
}
