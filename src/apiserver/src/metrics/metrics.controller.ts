import { Controller, Get, Header, Inject, Optional, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { renderBackgroundLoopMetrics } from '../common/background-loop-metrics';
import { renderDbConflictMetrics } from '../common/db-conflict-metrics';
import { renderHttpRequestMetrics } from '../common/http-request-metrics';
import { renderProcessMetrics, startProcessMetrics } from '../common/process-metrics';
import { renderDriveDirectMetrics } from '../drive/drive-direct-metrics';
import { FilesService } from '../files/files.service';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { MANAGED_RUNNER_SANDBOX_GATE, type ManagedRunnerSandboxGate } from '../managed-runners/managed-runner-sandbox-gate';
import { PrismaService } from '../prisma/prisma.service';
import { renderRunnerHintsMetrics } from '../realtime/runner-hints-metrics';
import { renderLinkHeartbeatMetrics } from '../runner-api/link-heartbeat-metrics';
import { renderRunEventSeqConflictMetrics } from '../runner-api/run-event-seq-conflicts';
import { renderCodexResetMetrics } from '../runners/codex-reset-metrics';
import { renderOpenListSinceMetrics } from '../sessions/open-list-since-metrics';
import { renderWatchMetrics } from '../watches/watch-metrics';
import { renderWikiModelMetrics } from '../wiki/wiki-model-metrics';
import { type CapacitySources, capacitySourcesFrom, renderCapacityMetrics } from './capacity-metrics';
import { renderFleetMetrics } from './fleet-metrics';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';

/**
 * Where the database-conflict counters are read from.
 *
 * Behind the ordinary bearer token, like every other route: an operator scrapes it with the token
 * they already have, and there is no second secret to distribute, rotate or leak. That is a
 * deliberate trade — a scraper needs a long-lived token — and it is the cheaper side of it, because
 * the alternative is a new credential whose whole job is to protect numbers that name no user, no
 * session, no task and no row.
 *
 * The body is bounded by construction. `common/db-conflict-metrics.ts` admits label values only
 * from closed unions and shape tests and caps the number of series, so this cannot become a
 * dump of anything a caller sent, however the server is used.
 */
@UseGuards(JwtAuthGuard)
@PatForbidden('NO_SCOPE')
@Controller('metrics')
@ReadsNeither()
export class MetricsController {
  private readonly capacity: CapacitySources;

  /**
   * The database is absent only where a module boots this controller without one; the Watch gauges are then not read.
   * The rest say which capacity limits this deployment has (capacity-metrics.ts), and are absent in such a module too.
   */
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() @Inject(MANAGED_RUNNER_RUNTIME) runtime?: ManagedRunnerRuntime | null,
    @Optional() @Inject(MANAGED_RUNNER_SANDBOX_GATE) sandboxGate?: ManagedRunnerSandboxGate,
    @Optional() files?: FilesService,
  ) {
    this.capacity = capacitySourcesFrom(runtime, sandboxGate, files?.config);
    // From boot rather than the first scrape, in every process that serves the metrics and in no other.
    startProcessMetrics();
  }

  /**
   * The counters, in Prometheus text exposition format.
   *
   * `version=0.0.4` is what a scraper content-negotiates for and what `promtool` parses. Express
   * re-serializes the type and puts its own `charset` first, which is why the test matches the
   * parameters rather than the whole string: a scraper parses them too.
   */
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4')
  @Header('Cache-Control', 'no-store')
  async read(): Promise<string> {
    return renderMetrics(this.prisma, this.capacity);
  }
}

/**
 * The whole body, as this route and the internal listener Prometheus scrapes (metrics-listener.ts) both serve it.
 * The Watch gauges and the wiki's System model are the parts read from the database, on every scrape
 * (watches/watch-metrics.ts, wiki/wiki-model-metrics.ts); the runner, session and task gauges are read from it at most
 * once per FLEET_GAUGES_TTL_MS (fleet-metrics.ts), and the capacity gauges at most once per CAPACITY_GAUGES_TTL_MS
 * (capacity-metrics.ts), for the limits `capacity` says this deployment has.
 */
export async function renderMetrics(prisma?: PrismaService, capacity?: CapacitySources): Promise<string> {
  return renderDbConflictMetrics() + renderCodexResetMetrics() + renderLinkHeartbeatMetrics() + renderRunEventSeqConflictMetrics()
    + renderRunnerHintsMetrics()
    + renderHttpRequestMetrics()
    + renderProcessMetrics()
    + renderBackgroundLoopMetrics()
    + renderDriveDirectMetrics()
    + renderOpenListSinceMetrics()
    + (await renderWatchMetrics(prisma))
    + (await renderWikiModelMetrics(prisma))
    + (await renderFleetMetrics(prisma))
    + (await renderCapacityMetrics(prisma, capacity));
}
