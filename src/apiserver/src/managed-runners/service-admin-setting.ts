import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { ServiceAdminChange, ServiceAdminSettings } from '@orbit/shared';
import { IsInt, IsNumber, Max, Min, ValidateIf } from 'class-validator';

import type { PrismaClient } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { publicPreviewsEnabled } from './sandbox-preview';

export const SERVICE_ACCOUNT_CAP = 3;
export const SERVICE_MAX_CPU_MILLIS = 2_000;
export const SERVICE_MAX_DISK_GIB = 32;
export const SERVICE_MIN_DISK_GIB = 4;
const SERVICE_MEMORY_GIB_PER_CORE = 4;
const SERVICE_DISK_GIB_PER_CORE = 16;

type DbReader = Pick<PrismaClient, 'serviceDeploymentSetting'>;

export const isServiceCpuMillis = (millis: number): boolean =>
  Number.isInteger(millis) && millis >= 250 && millis % 250 === 0;

export async function largestServiceCpuMillis(db: DbReader): Promise<number | null> {
  const row = await db.serviceDeploymentSetting.findUnique({ where: { id: 1 }, select: { largestCpuMillis: true } });
  return row ? row.largestCpuMillis : SERVICE_MAX_CPU_MILLIS;
}

export async function largestServiceDiskGiB(db: DbReader): Promise<number | null> {
  const row = await db.serviceDeploymentSetting.findUnique({ where: { id: 1 }, select: { largestDiskGiB: true } });
  return row ? row.largestDiskGiB : SERVICE_MAX_DISK_GIB;
}

/** The disk an App gets: as asked for, or else 4 GiB for each quarter core. */
export async function serviceDiskGiB(db: DbReader, cpuMillis: number, asked: number | null | undefined): Promise<number> {
  const largest = await largestServiceDiskGiB(db);
  if (asked === null || asked === undefined) return Math.min(cpuMillis / 250 * 4, largest ?? Infinity);
  if (!Number.isInteger(asked) || asked < SERVICE_MIN_DISK_GIB || (largest !== null && asked > largest)) {
    throw new BadRequestException(largest === null
      ? `An app's disk is a whole number of GiB, at least ${SERVICE_MIN_DISK_GIB}.`
      : `An app's disk is a whole number of GiB, from ${SERVICE_MIN_DISK_GIB} to ${largest}. An administrator sets the largest.`);
  }
  return asked;
}

export async function maxServicesPerAccount(db: DbReader): Promise<number | null> {
  const row = await db.serviceDeploymentSetting.findUnique({ where: { id: 1 }, select: { maxServicesPerAccount: true } });
  return row ? row.maxServicesPerAccount : SERVICE_ACCOUNT_CAP;
}

/** `PUT /admin/services`: any of the administrator settings, in one write. */
export class SetServiceAdminDto implements ServiceAdminChange {
  @ValidateIf((dto: SetServiceAdminDto) => dto.largestCpu !== null && dto.largestCpu !== undefined)
  @IsNumber()
  @Max(1_000_000)
  largestCpu?: number | null;

  @ValidateIf((dto: SetServiceAdminDto) => dto.maxServicesPerAccount !== null && dto.maxServicesPerAccount !== undefined)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxServicesPerAccount?: number | null;

  @ValidateIf((dto: SetServiceAdminDto) => dto.largestDiskGiB !== null && dto.largestDiskGiB !== undefined)
  @IsInt()
  @Min(SERVICE_MIN_DISK_GIB)
  @Max(1_000_000)
  largestDiskGiB?: number | null;
}

@Injectable()
export class ServiceAdminSettingsService {
  private readonly logger = new Logger('Services');

  constructor(private readonly prisma: PrismaService) {}

  async settings(): Promise<ServiceAdminSettings> {
    const [largest, cap, largestDiskGiB, publicPreviews] = await Promise.all([
      largestServiceCpuMillis(this.prisma),
      maxServicesPerAccount(this.prisma),
      largestServiceDiskGiB(this.prisma),
      publicPreviewsEnabled(this.prisma),
    ]);
    return {
      largestCpu: largest === null ? null : largest / 1000,
      maxServicesPerAccount: cap,
      largestDiskGiB,
      memoryGiBPerCore: SERVICE_MEMORY_GIB_PER_CORE,
      diskGiBPerCore: SERVICE_DISK_GIB_PER_CORE,
      publicPreviews,
    };
  }

  async set(adminId: string, change: ServiceAdminChange): Promise<ServiceAdminSettings> {
    if (change.largestCpu === undefined && change.maxServicesPerAccount === undefined && change.largestDiskGiB === undefined) {
      throw new BadRequestException('Name largestCpu, maxServicesPerAccount, largestDiskGiB, or several of them.');
    }
    const [currentLargest, currentCap, currentDisk] = await Promise.all([
      largestServiceCpuMillis(this.prisma),
      maxServicesPerAccount(this.prisma),
      largestServiceDiskGiB(this.prisma),
    ]);
    const largestDiskGiB = change.largestDiskGiB === undefined ? currentDisk : change.largestDiskGiB;
    if (largestDiskGiB !== null && (!Number.isInteger(largestDiskGiB) || largestDiskGiB < SERVICE_MIN_DISK_GIB)) {
      throw new BadRequestException(`The largest app disk is a whole number of GiB, at least ${SERVICE_MIN_DISK_GIB}, or empty for no limit.`);
    }
    const largestCpuMillis = change.largestCpu === undefined
      ? currentLargest
      : change.largestCpu === null ? null : Math.round(change.largestCpu * 1000);
    if (largestCpuMillis !== null && !isServiceCpuMillis(largestCpuMillis)) {
      throw new BadRequestException('The largest service is a positive number of CPU cores in steps of 0.25, or empty for no limit.');
    }
    const maxServices = change.maxServicesPerAccount === undefined
      ? currentCap
      : change.maxServicesPerAccount;
    if (maxServices !== null && (!Number.isInteger(maxServices) || maxServices < 1)) {
      throw new BadRequestException('Max apps per account must be a positive integer, or empty for no limit.');
    }
    if (currentLargest !== largestCpuMillis || currentCap !== maxServices || currentDisk !== largestDiskGiB) {
      await this.prisma.serviceDeploymentSetting.upsert({
        where: { id: 1 },
        create: { id: 1, largestCpuMillis, maxServicesPerAccount: maxServices, largestDiskGiB, updatedById: adminId },
        update: { largestCpuMillis, maxServicesPerAccount: maxServices, largestDiskGiB, updatedById: adminId, updatedAt: new Date() },
      });
      this.logger.log(
        `service settings changed by administrator ${adminId}: largest CPU ${largestCpuMillis === null ? 'no limit' : `${largestCpuMillis / 1000} cores`}, max services per account ${maxServices === null ? 'no limit' : maxServices}, largest disk ${largestDiskGiB === null ? 'no limit' : `${largestDiskGiB} GiB`}`,
      );
    }
    return this.settings();
  }
}
