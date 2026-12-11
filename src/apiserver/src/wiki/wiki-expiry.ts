import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';

import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { WikiService } from './wiki.service';

export const WIKI_EXPIRY_SWEEP = {
  /** How often the process that runs the singleton sweeps checks for expired non-challenge pending ops. */
  intervalMs: 60_000,
  /** Maximum due changesets inspected in one pass. */
  batchSize: 50,
  /** Maximum wall time spent per pass before yielding the rest to the next tick. */
  passBudgetMs: 15_000,
} as const;

/**
 * Periodic sweeper for expired non-challenge pending wiki ops (contracts/wiki.contract.json
 * `states.op` `pending -> expired`), running on the process that runs the singleton sweeps
 * (`ControlPlaneLeader`) alongside `WikiTrashPurge`.
 *
 * `op = 'challenge'` is explicitly never expired: clearing `challenged` on a clock would trigger
 * an infinite 14-day anchor-rechallenge loop.
 */
@Injectable()
export class WikiExpirySweeper implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('WikiExpiry');
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;
  private stopping = false;

  constructor(
    private readonly wiki: WikiService,
    /** Which process sweeps. `@Optional()` for a spec that calls `pass` itself. */
    @Optional() private readonly leader?: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => this.tick(), WIKI_EXPIRY_SWEEP.intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }

  /** The timer's run. Errors are logged and retried on the next tick. */
  private tick(): void {
    if (this.leader && !this.leader.leads()) return;
    if (this.running || this.stopping) return;
    this.running = this.pass()
      .catch((error) => this.logger.error(`expired wiki ops sweep failed, and the next pass goes on: ${(error as Error).message}`))
      .finally(() => {
        this.running = undefined;
      });
  }

  /** One pass, logged when any pending op expired. */
  async pass(now = new Date()): Promise<{ expiredOps: number; settledChangesets: number }> {
    const result = await this.wiki.expirePendingOps({
      now,
      batchSize: WIKI_EXPIRY_SWEEP.batchSize,
      passBudgetMs: WIKI_EXPIRY_SWEEP.passBudgetMs,
      stopped: () => this.stopping,
    });
    if (result.expiredOps > 0) {
      this.logger.log(`expired ${result.expiredOps} pending wiki op(s) across ${result.settledChangesets} settled changeset(s)`);
    }
    return result;
  }
}
