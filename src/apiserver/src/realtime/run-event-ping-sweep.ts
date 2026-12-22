import { setTimeout as delay } from 'node:timers/promises';

import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { notNoiseSql } from '../common/system-noise';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from './control-plane-leader';

/** How long one batch may wait for a lock on the table or on the sweep's own row. It never waits for a run_event row. */
const LOCK_TIMEOUT_MS = 2_000;

/**
 * How long one statement of a batch may run. A stop waits for the batch in flight, and the apiserver exits 1 at STOP_MS
 * (25 s, common/graceful-stop.ts): this leaves 10 s of it. In the rehearsal (2026-12-21, a disk reading 0.66 MB/s) the
 * DELETE's parse, bind and execute took 3.8 s at p99 and 14.4 s at most; one that times out runs again at the next try.
 */
const STATEMENT_TIMEOUT_MS = 15_000;

/** How long the client allows a whole batch: longer than its statements may take, so PostgreSQL is what ends one. */
const BATCH_TRANSACTION = { timeout: 90_000, maxWait: 10_000 };

const PROGRESS_LOG_MS = 5 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

/** The sweep's constants. Nothing provides others in the apiserver; a spec can pass them to the constructor. */
export interface RunEventPingSweepPace {
  /** Heap pages one batch covers. */
  pagesPerBatch: number;
  /** The WAL written since the pass began is held to this. */
  walBytesPerHour: number;
  /** The least time between two batches: one that deleted nothing wrote no WAL to wait for. */
  minPauseMs: number;
  /** How often a process asks whether it should be sweeping. A failed batch waits for the next tick, at most this long. */
  tickMs: number;
}

const PACE: RunEventPingSweepPace = {
  pagesPerBatch: 256,
  // Run at this pace in the rehearsal (2026-12-22): 680,000 pings an hour, and the autovacuum that follows writes 0.7 to
  // 0.9 bytes for each byte the sweep writes. Production writes about 0.7 GB an hour of its own, so the standby receives
  // 1.1 to 1.2 GB an hour, and production's 12.7 million pings take 17 to 20 hours, or more if its disk stalls.
  walBytesPerHour: 250_000_000,
  minPauseMs: 250,
  tickMs: 60_000,
};

/** Optional injection of another pace. The apiserver provides none, so the process uses PACE. */
export const RUN_EVENT_PING_SWEEP_PACE = Symbol('RUN_EVENT_PING_SWEEP_PACE');

export const RUN_EVENT_PING_SWEEP_MODES = ['on', 'off'] as const;

export interface RunEventPingSweepSwitch {
  on: boolean;
  /** Set when the environment named something other than on or off; the sweep is then off. */
  problem: string | null;
}

/**
 * ORBIT_RUN_EVENT_PING_SWEEP: unset, empty or `on` is on; `off` is off. Any other value is off, never the default:
 * a switch somebody reached for and mistyped must not start a delete that cannot be undone. Read at start, so a
 * restart is all it takes either way; a sweep stopped halfway goes on from there.
 */
export function readRunEventPingSweepSwitch(env: NodeJS.ProcessEnv = process.env): RunEventPingSweepSwitch {
  const raw = env.ORBIT_RUN_EVENT_PING_SWEEP;
  const value = raw?.trim().toLowerCase() ?? '';
  if (value === '' || value === 'on') return { on: true, problem: null };
  if (value === 'off') return { on: false, problem: null };
  return {
    on: false,
    problem:
      `ORBIT_RUN_EVENT_PING_SWEEP=${JSON.stringify(raw)} is none of ${RUN_EVENT_PING_SWEEP_MODES.join(', ')}: ` +
      'the sweep is off',
  };
}

export function runEventPingSweepOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return readRunEventPingSweepSwitch(env).on;
}

/**
 * A stored progress ping: `notNoiseSql`'s complement, asked only of a JSON object. `payload - 'model'` raises on a
 * scalar, and a CASE is what keeps PostgreSQL from evaluating it there.
 */
const storedPingSql = Prisma.sql`CASE WHEN type = 'system' AND jsonb_typeof(payload) = 'object' THEN NOT (${notNoiseSql}) ELSE false END`;

/**
 * Deletes the pings on heap pages [from, to), all but one that is its session's highest seq: the claim, the reclaim and
 * the runner link number new events from max(seq), and deleting that row would hand its number out again.
 *
 * Only rows this statement has locked are deleted, and a row somebody else has locked is skipped, so it waits for no row.
 * OFFSET 0 keeps the EXISTS a probe of (session_id, seq) per ping; planned as a join it could read the whole table.
 */
export function deletePingsSql(from: number, to: number): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM run_event WHERE ctid = ANY (ARRAY(
      SELECT e.ctid FROM run_event e
       WHERE e.ctid >= ${`(${from},0)`}::tid AND e.ctid < ${`(${to},0)`}::tid
         AND ${storedPingSql}
         AND EXISTS (
           SELECT 1 FROM run_event later WHERE later.session_id = e.session_id AND later.seq > e.seq OFFSET 0
         )
         FOR UPDATE OF e SKIP LOCKED
    ))`;
}

/**
 * A batch's settings, for its transaction only. With sequential scans off the range is read as a TID Range Scan whatever
 * the planner's statistics say: one sequential scan per batch would read the whole heap thousands of times.
 */
export const batchSettingsSql = Prisma.sql`
  SELECT set_config('lock_timeout', ${`${LOCK_TIMEOUT_MS}ms`}, true),
         set_config('statement_timeout', ${`${STATEMENT_TIMEOUT_MS}ms`}, true),
         set_config('enable_seqscan', 'off', true)`;

interface SweepState {
  nextPage: number;
  endPage: number;
  rowsDeleted: number;
  walBytes: number;
  completedAt: Date | null;
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const tally = (state: SweepState) => `${state.rowsDeleted} row(s) deleted, ${megabytes(state.walBytes)} of WAL`;

/**
 * Deletes the progress pings run_event stored before they were dropped at ingest (common/system-noise.ts), once.
 *
 * It walks the heap in page ranges up to the size the table had when the sweep first started, one short transaction
 * each, and saves its position in that transaction (`run_event_ping_sweep`): a restart, another process taking over or a
 * failed batch goes on from the first page not covered. At the end it records that and never scans again.
 *
 * Only the process that holds the singleton lock sweeps (control-plane-leader.ts). One that has just lost it can overlap
 * the one that took it; each batch reads its range from the sweep's row under that row's lock, so they take turns.
 *
 * The pace is set by WAL, which is what a standby and an archive have to keep up with: the LSN's advance across each
 * batch, which counts whatever else was written meanwhile too.
 */
@Injectable()
export class RunEventPingSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('RunEventPingSweep');
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly leader: ControlPlaneLeader,
    @Optional() @Inject(RUN_EVENT_PING_SWEEP_PACE) private readonly pace: RunEventPingSweepPace = PACE,
  ) {}

  onApplicationBootstrap(): void {
    const reading = readRunEventPingSweepSwitch();
    if (reading.problem) this.logger.warn(reading.problem);
    if (!reading.on) {
      this.logger.log(
        reading.problem
          ? 'off: stored progress pings stay in run_event'
          : 'off (ORBIT_RUN_EVENT_PING_SWEEP=off): stored progress pings stay in run_event',
      );
      return;
    }
    this.timer = setInterval(() => {
      if (this.leader.leads()) this.run(() => this.pass());
    }, this.pace.tickMs);
    this.timer.unref();
    this.run(() => this.announce());
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    this.stop.abort();
    await this.running;
  }

  /** One thing at a time. What fails is said here, and the next tick goes on from the saved page. */
  private run(work: () => Promise<void>): void {
    if (this.running) return;
    this.running = work()
      .catch((error) => this.logger.warn(`failed, and the next try goes on from the saved page: ${(error as Error).message}`))
      .finally(() => {
        this.running = undefined;
      });
  }

  /** The line at start: where the sweep is. Once it is complete this process has nothing left to do. */
  private async announce(): Promise<void> {
    const state = await this.read();
    if (!state) this.logger.log('on: not started yet; the process that runs the singleton sweeps starts it');
    else if (state.completedAt) this.finished(state);
    else this.logger.log(`resuming at page ${state.nextPage} of ${state.endPage} (${tally(state)} so far)`);
  }

  private finished(state: SweepState): void {
    clearInterval(this.timer);
    this.logger.log(`complete since ${state.completedAt!.toISOString()}: ${state.endPage} page(s) scanned, ${tally(state)}`);
  }

  /** From the saved page to the end, for as long as this process leads and is not stopping. */
  private async pass(): Promise<void> {
    await this.begin();
    let state = (await this.read())!;
    const began = performance.now();
    const walBefore = state.walBytes;
    let saidAt = began;
    while (!state.completedAt) {
      if (this.stop.signal.aborted || !this.leader.leads()) return;
      const [{ lsn }] = await this.prisma.$queryRaw<Array<{ lsn: string }>>`SELECT pg_current_wal_lsn()::text AS "lsn"`;
      await this.batch();
      await this.countWal(lsn);
      state = (await this.read())!;
      if (state.completedAt) break;
      if (performance.now() - saidAt >= PROGRESS_LOG_MS) {
        saidAt = performance.now();
        this.logger.log(`page ${state.nextPage} of ${state.endPage} done: ${tally(state)}`);
      }
      const due = began + ((state.walBytes - walBefore) / this.pace.walBytesPerHour) * HOUR_MS;
      await this.pause(Math.max(this.pace.minPauseMs, due - performance.now()));
    }
    this.finished(state);
  }

  /** The sweep's row, made by the first pass: the heap's size then is where the scan ends, and an empty heap is done. */
  private async begin(): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO run_event_ping_sweep (end_page, completed_at)
      SELECT heap.pages, CASE WHEN heap.pages = 0 THEN now() END
        FROM (SELECT pg_relation_size('run_event') / current_setting('block_size')::bigint AS pages) heap
      ON CONFLICT (id) DO NOTHING`;
  }

  private async read(): Promise<SweepState | null> {
    const row = await this.prisma.runEventPingSweep.findUnique({ where: { id: 1 } });
    return row && {
      nextPage: Number(row.nextPage),
      endPage: Number(row.endPage),
      rowsDeleted: Number(row.rowsDeleted),
      walBytes: Number(row.walBytes),
      completedAt: row.completedAt,
    };
  }

  /** One range: its pings deleted and the position moved past it, or neither. */
  private batch(): Promise<void> {
    return withTransactionRetry(
      this.prisma,
      async (tx) => {
        await tx.$executeRaw(batchSettingsSql);
        const [at] = await tx.$queryRaw<Array<{ from: bigint; end: bigint }>>`
          SELECT next_page AS "from", end_page AS "end" FROM run_event_ping_sweep
           WHERE id = 1 AND completed_at IS NULL FOR UPDATE`;
        if (!at) return;
        const from = Number(at.from);
        const to = Math.min(from + this.pace.pagesPerBatch, Number(at.end));
        const deleted = await tx.$executeRaw(deletePingsSql(from, to));
        await tx.$executeRaw`
          UPDATE run_event_ping_sweep
             SET next_page = ${to}::bigint,
                 rows_deleted = rows_deleted + ${deleted}::bigint,
                 completed_at = CASE WHEN ${to}::bigint >= end_page THEN now() END
           WHERE id = 1`;
      },
      { ...loggedRetry(this.logger, 'runEventPingSweep.batch'), transaction: BATCH_TRANSACTION },
    );
  }

  /** Adds the WAL written since `lsn`, read after the batch's commit: before it, its records may still be in memory. */
  private async countWal(lsn: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE run_event_ping_sweep
         SET wal_bytes = wal_bytes + pg_wal_lsn_diff(pg_current_wal_lsn(), ${lsn}::pg_lsn)::bigint
       WHERE id = 1`;
  }

  /** Cut short when the process stops. */
  private async pause(ms: number): Promise<void> {
    await delay(ms, undefined, { signal: this.stop.signal, ref: false }).catch(() => undefined);
  }
}
