import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { orbitModelsEnabled } from './orbit-models';
import { OrbitModelsGatewayService } from './orbit-models-gateway.service';

const SWEEP_INTERVAL_MS = 60 * 1000;

/**
 * Releases Orbit models holds left behind by a server crash after their 15-minute TTL (docs/orbit-models-design.md §5.3).
 * Runs only on the control-plane leader and touches nothing while ORBIT_MODELS_ENABLED is off.
 */
@Injectable()
export class OrbitModelsHoldSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(OrbitModelsHoldSweep.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;

  constructor(
    private readonly gateway: OrbitModelsGatewayService,
    @Optional() private readonly leader?: ControlPlaneLeader,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => this.tick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  private tick(): void {
    if (!orbitModelsEnabled()) return;
    if (this.leader && !this.leader.leads()) return;
    if (this.running) return;
    this.running = this.gateway.expireStaleHolds()
      .catch((error: unknown) => this.log.warn(`could not expire stale holds: ${(error as Error)?.message}`))
      .finally(() => {
        this.running = undefined;
      });
  }
}
