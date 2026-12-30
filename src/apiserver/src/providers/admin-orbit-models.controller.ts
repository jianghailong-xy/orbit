import { Controller, Get, NotFoundException, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { OrbitModelsAdminUsage } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { orbitModelsEnabled } from './orbit-models';

/**
 * Admin → Orbit models (docs/orbit-models-design.md §4, §5.3): daily recorded charges (per currency, never summed
 * across currencies) and DeepSeek costs for settled requests. DeepSeek exposes only current remaining balance
 * (`GET /user/balance`) to an API key and no daily spend endpoint, so administrators review these daily totals here.
 * With ORBIT_MODELS_ENABLED off, answers 404 like a route that does not exist.
 */
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@PatForbidden('ADMIN')
@Controller('admin/orbit-models')
@ReadsNeither()
export class AdminOrbitModelsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('usage')
  async usage(@Req() req: Request): Promise<OrbitModelsAdminUsage> {
    if (!orbitModelsEnabled()) throw new NotFoundException(`Cannot GET ${req.originalUrl ?? req.url}`);
    const rows = await this.prisma.$queryRaw<Array<{
      day: string;
      currency: string;
      requests: number;
      peak_requests: number;
      charged: string;
      deepseek_cost: string;
    }>>`
      SELECT to_char("sent_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "day",
             "currency",
             COUNT(*)::int AS "requests",
             COUNT(*) FILTER (WHERE "peak")::int AS "peak_requests",
             COALESCE(SUM("charged_amount"), 0)::text AS "charged",
             COALESCE(SUM("deepseek_cost"), 0)::text AS "deepseek_cost"
        FROM "orbit_model_usage"
       WHERE "state" = 'SETTLED'
       GROUP BY 1, 2
       ORDER BY 1 DESC, 2 ASC`;
    const byDay = new Map<string, { requests: number; peakRequests: number; charges: Record<string, string>; deepseekCostUsd: bigint }>();
    for (const row of rows) {
      let entry = byDay.get(row.day);
      if (!entry) {
        entry = { requests: 0, peakRequests: 0, charges: {}, deepseekCostUsd: 0n };
        byDay.set(row.day, entry);
      }
      entry.requests += row.requests;
      entry.peakRequests += row.peak_requests;
      entry.charges[row.currency] = row.charged;
      entry.deepseekCostUsd += BigInt(row.deepseek_cost);
    }
    return {
      days: [...byDay.entries()].map(([day, entry]) => ({
        day,
        requests: entry.requests,
        peakRequests: entry.peakRequests,
        charges: entry.charges,
        deepseekCostUsd: entry.deepseekCostUsd.toString(),
      })),
    };
  }
}
