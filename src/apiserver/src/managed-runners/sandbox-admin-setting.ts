import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { SandboxAdminChange, SandboxAdminSettings } from '@orbit/shared';
import { IsBoolean, IsNumber, IsOptional, Max, ValidateIf } from 'class-validator';

import { PrismaService } from '../prisma/prisma.service';
import { largestSandboxCpuMillis } from './managed-sandbox-capacity';
import { publicPreviewsEnabled } from './sandbox-preview';
import { isSandboxCpu, sandboxSizes } from './sandbox-sizes';
import { SANDBOX_RUNTIME, type SandboxRuntime } from './sandbox-worker';

/**
 * "Largest sandbox (CPU cores)", Admin → Sandboxes (docs/sandbox-design.md §5; `sandbox_deployment_setting`,
 * migration 2202): the most CPU one sandbox may ask for, which an administrator raises, lowers or clears. Its memory
 * needs no setting of its own: it follows the CPU (sandbox-sizes.ts). No row is the default, 16 cores; a row holding
 * null is no limit, and the namespace's ResourceQuota is then the only bound. Admission reads it in the transaction
 * of every create and wake (`largestSandboxCpuMillis`, managed-sandbox-capacity.ts), so a change holds from the next
 * one, with no restart.
 */

/** `PUT /admin/sandboxes`: either administrator setting, or both in one write. */
export class SetSandboxAdminDto implements SandboxAdminChange {
  @ValidateIf((dto: SetSandboxAdminDto) => dto.largestCpu !== null && dto.largestCpu !== undefined)
  @IsNumber()
  @Max(1_000_000)
  largestCpu?: number | null;

  @IsOptional() @IsBoolean() publicPreviews?: boolean;
}

@Injectable()
export class SandboxAdminSettingsService {
  private readonly logger = new Logger('Sandboxes');

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null,
  ) {}

  /** `GET /admin/sandboxes`: the sandbox size limits and whether public previews are enabled. */
  async settings(): Promise<SandboxAdminSettings> {
    const [largest, publicPreviews] = await Promise.all([
      largestSandboxCpuMillis(this.prisma), publicPreviewsEnabled(this.prisma),
    ]);
    const sizes = sandboxSizes(this.runtime?.lifecycle.sandbox);
    return {
      largestCpu: largest === null ? null : largest / 1000,
      memoryGiBPerCore: sizes.memoryGiBPerCore,
      diskGiBPerCore: sizes.diskGiBPerCore,
      publicPreviews,
    };
  }

  /** `PUT /admin/sandboxes`: set one or both switches. Asking for what is already in force writes nothing. */
  async set(adminId: string, change: SandboxAdminChange): Promise<SandboxAdminSettings> {
    if (change.largestCpu === undefined && change.publicPreviews === undefined) {
      throw new BadRequestException('Name largestCpu, publicPreviews, or both.');
    }
    const [currentLargest, currentPublic] = await Promise.all([
      largestSandboxCpuMillis(this.prisma), publicPreviewsEnabled(this.prisma),
    ]);
    const largestCpuMillis = change.largestCpu === undefined
      ? currentLargest : change.largestCpu === null ? null : change.largestCpu * 1000;
    if (largestCpuMillis !== null && !isSandboxCpu(largestCpuMillis)) {
      throw new BadRequestException('The largest sandbox is a positive number of CPU cores in steps of 0.5, or empty for no limit.');
    }
    const publicPreviews = change.publicPreviews ?? currentPublic;
    if (currentLargest !== largestCpuMillis || currentPublic !== publicPreviews) {
      await this.prisma.sandboxDeploymentSetting.upsert({
        where: { id: 1 },
        create: { id: 1, largestCpuMillis, publicPreviews, updatedById: adminId },
        update: { largestCpuMillis, publicPreviews, updatedById: adminId, updatedAt: new Date() },
      });
      this.logger.log(`sandbox settings changed by administrator ${adminId}: largest CPU ${change.largestCpu === undefined ? 'unchanged' : change.largestCpu === null ? 'no limit' : `${change.largestCpu} cores`}, public previews ${publicPreviews ? 'on' : 'off'}`);
    }
    return this.settings();
  }
}
