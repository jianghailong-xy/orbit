import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { SandboxAdminChange, SandboxAdminSettings } from '@orbit/shared';
import { IsNumber, Max, ValidateIf } from 'class-validator';

import { PrismaService } from '../prisma/prisma.service';
import { largestSandboxCpuMillis } from './managed-sandbox-capacity';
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

/** `PUT /admin/sandboxes`: a number of cores, or null for no limit. Its steps are checked where it is saved. */
export class SetSandboxAdminDto implements SandboxAdminChange {
  @ValidateIf((dto: SetSandboxAdminDto) => dto.largestCpu !== null)
  @IsNumber()
  @Max(1_000_000)
  largestCpu!: number | null;
}

@Injectable()
export class SandboxAdminSettingsService {
  private readonly logger = new Logger('Sandboxes');

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null,
  ) {}

  /** `GET /admin/sandboxes`: the limit, and the ratios the server's profile gives a sandbox's memory and disk. */
  async settings(): Promise<SandboxAdminSettings> {
    const largest = await largestSandboxCpuMillis(this.prisma);
    const sizes = sandboxSizes(this.runtime?.lifecycle.sandbox);
    return {
      largestCpu: largest === null ? null : largest / 1000,
      memoryGiBPerCore: sizes.memoryGiBPerCore,
      diskGiBPerCore: sizes.diskGiBPerCore,
    };
  }

  /** `PUT /admin/sandboxes`: set it, as `adminId`. Asking for what it is already writes nothing. */
  async setLargest(adminId: string, largestCpu: number | null): Promise<SandboxAdminSettings> {
    const largestCpuMillis = largestCpu === null ? null : largestCpu * 1000;
    if (largestCpuMillis !== null && !isSandboxCpu(largestCpuMillis)) {
      throw new BadRequestException('The largest sandbox is a positive number of CPU cores in steps of 0.5, or empty for no limit.');
    }
    if ((await largestSandboxCpuMillis(this.prisma)) !== largestCpuMillis) {
      await this.prisma.sandboxDeploymentSetting.upsert({
        where: { id: 1 },
        create: { id: 1, largestCpuMillis, updatedById: adminId },
        update: { largestCpuMillis, updatedById: adminId, updatedAt: new Date() },
      });
      this.logger.log(`largest sandbox set to ${largestCpu === null ? 'no limit' : `${largestCpu} cores`} by administrator ${adminId}`);
    }
    return this.settings();
  }
}
