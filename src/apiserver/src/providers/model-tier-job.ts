import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { evaluateTiers, type TierEvaluation } from '../tasks/model-tier-evaluation';
import { TIER_EVIDENCE_RULE_VERSION } from '../tasks/model-tier-evidence';
import { readTierEvidence } from '../tasks/model-tier-evidence-query';
import { modelTierTableOf, type ModelTierDb } from '../tasks/model-tier-table';
import { ModelTierNotices } from './model-tier-notices';

/** How often the job wakes, and how old the last evaluation has to be for a wake to evaluate (§7.1). */
const WAKE_EVERY_MS = 60 * 60 * 1000;
export const EVALUATE_EVERY_MS = 24 * 60 * 60 * 1000;

/** How long after a start the first wake comes, once the process has had time to take the singleton lock. */
const FIRST_WAKE_DELAY_MS = 60 * 1000;

/** The one row of `model_tier_adaptive_state`. */
const ADAPTIVE_ROW = 1;

/** How long an evaluation may hold its transaction: one aggregate query over the window's runs, then a write per row. */
const EVALUATION_TIMEOUT_MS = 120_000;

/**
 * The adaptive tiers' daily job, measuring (docs/model-tier-adaptive-design.md §7.1): on the process that runs the
 * singleton sweeps it wakes hourly and evaluates when the last evaluation is 24 hours old, so a restart or a change of
 * leader neither skips a day nor runs one twice.
 *
 * An evaluation is one transaction under the lock Admin's writes hold (`pg_advisory_xact_lock(4002143, 0)`,
 * admin-model-tiers.service.ts), so an admin's edit and the job never interleave, and two processes that both believe
 * they lead evaluate one after the other: the second finds the first one's date and stops. Inside it the job reads
 * whether it is due, the table and the evidence, and writes each cell's standing with its place in its tier's queue,
 * one `SHOWN_WORSE` entry for each cell that state begins for at a tier the rules cannot remove, each tier's eligible
 * first runs a day, and the date. Once it has committed, this process reads its copy of the table again (the others
 * within REREAD_MS) and the admins are told of each entry.
 *
 * Adaptive tiers off: no evaluation. The other two switches stop a draw each, and nothing here.
 *
 * It moves no tier. Episodes, the gate and the rules that change a row are the job's deciding half.
 */
@Injectable()
export class ModelTierJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ModelTierJob.name);
  private first?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: ModelTierNotices,
    /** Which process evaluates. `@Optional()` for a spec that calls `wake` itself. */
    @Optional() private readonly leader?: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    this.first = setTimeout(() => this.tick(), FIRST_WAKE_DELAY_MS);
    this.timer = setInterval(() => this.tick(), WAKE_EVERY_MS);
    this.first.unref();
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearTimeout(this.first);
    clearInterval(this.timer);
    await this.running;
  }

  private tick(): void {
    if (this.leader && !this.leader.leads()) return;
    if (this.running) return;
    this.running = this.wake()
      .catch((error) => this.logger.error(`the model tier evaluation stopped and is tried again in an hour: ${(error as Error)?.message}`))
      .finally(() => {
        this.running = undefined;
      });
  }

  /**
   * One wake, as of `now` (a spec's clock, or the time it runs): the evaluation when one is due, and null when
   * Adaptive tiers is off or the last evaluation is less than a day old.
   */
  async wake(now: Date = new Date()): Promise<TierEvaluation | null> {
    const evaluation = await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(4002143, 0)`;
      const state = await tx.modelTierAdaptiveState.findUnique({ where: { id: ADAPTIVE_ROW } });
      if (state && !state.enabled) return null;
      if (state?.lastEvaluatedAt && now.getTime() - state.lastEvaluatedAt.getTime() < EVALUATE_EVERY_MS) return null;

      const rows = await modelTierTableOf(tx as unknown as ModelTierDb).rows();
      const stored = new Map((await tx.modelTier.findMany({ select: { id: true, standing: true } }))
        .map((row) => [row.id, row.standing as unknown]));
      const found = evaluateTiers({ rows, stored, evidence: await readTierEvidence(tx, now), now });

      // By hand: a standing is no edit of the row, and `updated_at` goes on saying when a person last saved it.
      for (const [id, standing] of found.standings) {
        await tx.$executeRaw`UPDATE "model_tier" SET "standing" = ${JSON.stringify(standing)}::jsonb WHERE "id" = ${id}::uuid`;
      }
      for (const decision of found.shownWorse) {
        await tx.modelTierEvent.create({ data: {
          tierRowId: decision.rowId,
          rowName: decision.rowName,
          kind: 'SHOWN_WORSE',
          tier: decision.tier,
          tiersBefore: decision.tiers as Prisma.InputJsonValue,
          tiersAfter: decision.tiers as Prisma.InputJsonValue,
          evidence: decision.evidence as unknown as Prisma.InputJsonValue,
          createdAt: now,
        } });
      }
      const counted = { lastEvaluatedAt: now, ruleVersion: TIER_EVIDENCE_RULE_VERSION, eligibleFirstRuns: found.eligibleFirstRuns };
      await tx.modelTierAdaptiveState.upsert({
        where: { id: ADAPTIVE_ROW }, create: { id: ADAPTIVE_ROW, ...counted }, update: counted,
      });
      return found;
    }, loggedRetry(this.logger, 'modelTiers.evaluate', { transaction: { timeout: EVALUATION_TIMEOUT_MS } }));
    if (!evaluation) return null;

    // The evaluation is written: a copy that cannot be read again now is read again within REREAD_MS.
    await modelTierTableOf(this.prisma as unknown as ModelTierDb).refresh()
      .catch((error) => this.logger.warn(`the model tier table was not read again: ${(error as Error)?.message}`));
    for (const decision of evaluation.shownWorse) {
      await this.notices.announce({
        kind: 'SHOWN_WORSE', rowName: decision.rowName, tier: decision.tier, tiersAfter: decision.tiers, evidence: decision.evidence,
      });
    }
    this.logger.log(`evaluated the model tiers: ${evaluation.standings.size} row(s) written, ${evaluation.shownWorse.length} cell(s) newly below the others of their tier`);
    return evaluation;
  }
}
