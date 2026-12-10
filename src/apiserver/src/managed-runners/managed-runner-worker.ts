import { Logger } from '@nestjs/common';

import type { ManagedRunnerManager, TransientWaitKind } from './managed-runner-manager';

/** Mappings visited per pass. */
export const MANAGED_RUNNER_PASS_BATCH = 50;

/** Initial fast re-kick delay for transient provisioning/starting waits. */
export const MANAGED_RUNNER_FAST_REKICK_BASE_MS = 500;

/** Maximum elapsed window of fast re-kicks for a single transient wait before falling back to steady-state polling. */
export const MANAGED_RUNNER_FAST_REKICK_MAX_WINDOW_MS = 10_000;

export interface ManagedRunnerWorkerOptions {
  /** Initial fast re-kick delay (default 500 ms). */
  fastRekickBaseMs?: number;
  /** Elapsed window after which a persistent transient wait falls back to `intervalMs` (default 10 000 ms). */
  fastRekickMaxWindowMs?: number;
  /** Clock used for fast re-kick windows and timer ordering (default `Date.now`). */
  now?: () => number;
}

interface FastWaitState {
  kind: TransientWaitKind;
  startedAt: number;
  attempts: number;
}

/**
 * The reconcile loop: one per replica, constructed and started only when the feature is enabled
 * and the environment profile is valid. A pass reads the mappings that need work from the database
 * — the durable work queue, so the first pass after a restart picks up every provisioning that was
 * in flight — and reconciles each under its own lease. A request that changed a mapping kicks a
 * pass at once; a transient provisioning/starting wait (unbound PVC, PV readback, removing instance,
 * or STARTING awaiting Pod Running/first heartbeat) schedules a short bounded fast re-kick with
 * exponential backoff capped after ~10 s; steady-state READY/SLEEPING/FAILED passes run every poll
 * interval.
 *
 * With several Docker channel hosts there is one manager per host, each driving only its own
 * location's mappings, and a pass visits each in turn: a host whose channel cannot be reached (or
 * whose pool cannot be read) fails its own share of the pass, and the others still run. A host whose
 * backend is marked unreachable is first asked one cheap question (`recheckReachability`), at most
 * once per poll interval, so it is noticed when it returns even with no mapping to call on it; its
 * mappings are driven again in the pass whose recheck it answers, and wait until then.
 */
export class ManagedRunnerWorker {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private timerDueAt?: number;
  /** The pass in flight. A replica never runs two. */
  private pass?: Promise<void>;
  /** Shortest requested delay for the next pass while a pass is in flight (0 = immediate kick). */
  private pendingDelayMs?: number;
  /** Transient waits observed during the currently executing `drain()`. */
  private activePassWaits?: Map<string, TransientWaitKind>;
  /** Per-mapping bounded fast re-kick state across consecutive transient waits. */
  private readonly fastWaits = new Map<string, FastWaitState>();

  private readonly managers: readonly ManagedRunnerManager[];
  private readonly fastRekickBaseMs: number;
  private readonly fastRekickMaxWindowMs: number;
  private readonly now: () => number;

  constructor(
    manager: ManagedRunnerManager | readonly ManagedRunnerManager[],
    private readonly intervalMs: number,
    private readonly log: Pick<Logger, 'error'> = new Logger('ManagedRunnerWorker'),
    options: ManagedRunnerWorkerOptions = {},
  ) {
    this.managers = Array.isArray(manager) ? manager : [manager as ManagedRunnerManager];
    this.fastRekickBaseMs = options.fastRekickBaseMs ?? MANAGED_RUNNER_FAST_REKICK_BASE_MS;
    this.fastRekickMaxWindowMs = options.fastRekickMaxWindowMs ?? MANAGED_RUNNER_FAST_REKICK_MAX_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
    for (const m of this.managers) {
      if (!Object.isExtensible(m)) continue;
      const previous = m.onTransientWait;
      m.onTransientWait = (id, kind) => {
        previous?.(id, kind);
        this.activePassWaits?.set(id, kind);
      };
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerDueAt = undefined;
    this.pendingDelayMs = undefined;
    this.fastWaits.clear();
    await this.pass;
  }

  /** Something wanted changed: pass now rather than at the next interval. */
  kick(): void {
    if (!this.running) return;
    if (this.pass) {
      this.pendingDelayMs = 0;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerDueAt = undefined;
    this.tick();
  }

  /**
   * Schedule a pass after at most `delayMs` (clamped to `[0, intervalMs]`), replacing a later timer
   * without delaying one already scheduled sooner.
   */
  kickAfter(delayMs: number): void {
    if (!this.running) return;
    const clamped = Math.max(0, Math.min(delayMs, this.intervalMs));
    if (this.pass) {
      this.pendingDelayMs = this.pendingDelayMs === undefined ? clamped : Math.min(this.pendingDelayMs, clamped);
      return;
    }
    const dueAt = this.now() + clamped;
    if (this.timer && this.timerDueAt !== undefined && this.timerDueAt <= dueAt) return;
    if (this.timer) clearTimeout(this.timer);
    this.schedule(clamped);
  }

  /** One pass: wake the sleeping mappings that work is waiting for, then every mapping that is due. */
  async drain(): Promise<void> {
    const passWaits = new Map<string, TransientWaitKind>();
    this.activePassWaits = passWaits;
    try {
      // The sweep reads every sleeping runner, whatever its host: once a pass is enough.
      try {
        await this.managers[0].sweepDemand();
      } catch (error) {
        this.log.error(`managed runner demand sweep failed: ${(error as Error).message}`);
      }
      if (this.managers.length === 1) {
        await this.drainOne(this.managers[0]);
        return;
      }
      for (const manager of this.managers) {
        try {
          // A host marked unreachable is asked once more, so that one no mapping calls on is
          // placed on again once it is back (managed-runner-placement.ts). While it stays marked its
          // mappings wait: each would only spend a failed call on it, and calls to a host whose address
          // drops packets take until their connect timeout, which the other hosts' share would wait out.
          await manager.backend.recheckReachability?.();
          if (manager.backend.unreachable) continue;
          await this.drainOne(manager);
        } catch (error) {
          const { clusterKey, namespace } = manager.backend.location;
          this.log.error(`managed runner pass failed on ${clusterKey}/${namespace}: ${(error as Error).message}`);
        }
      }
    } finally {
      this.activePassWaits = undefined;
      this.applyTransientWaits(passWaits);
    }
  }

  private async drainOne(manager: ManagedRunnerManager): Promise<void> {
    for (const id of await manager.dueMappings(MANAGED_RUNNER_PASS_BATCH)) {
      try {
        await manager.reconcile(id);
      } catch (error) {
        this.log.error(`managed runner ${id}: pass failed: ${(error as Error).message}`);
      }
    }
  }

  private applyTransientWaits(waits: Map<string, TransientWaitKind>): void {
    for (const id of [...this.fastWaits.keys()]) {
      if (!waits.has(id)) this.fastWaits.delete(id);
    }
    if (waits.size === 0) return;
    const now = this.now();
    let soonest: number | undefined;
    for (const [id, kind] of waits) {
      let entry = this.fastWaits.get(id);
      if (!entry || entry.kind !== kind) {
        entry = { kind, startedAt: now, attempts: 0 };
        this.fastWaits.set(id, entry);
      }
      const elapsed = Math.max(0, now - entry.startedAt);
      const delay = this.fastRekickBaseMs * 2 ** entry.attempts;
      if (delay < this.intervalMs && elapsed + delay <= this.fastRekickMaxWindowMs) {
        entry.attempts += 1;
        soonest = soonest === undefined ? delay : Math.min(soonest, delay);
      }
    }
    if (soonest !== undefined) this.kickAfter(soonest);
  }

  private schedule(delayMs: number): void {
    this.timerDueAt = this.now() + delayMs;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.timerDueAt = undefined;
      this.tick();
    }, delayMs);
    this.timer.unref(); // never what keeps a process alive
  }

  private tick(): void {
    if (!this.running || this.pass) return;
    this.pass = this.drain()
      .catch((error: Error) => this.log.error(`managed runner pass failed: ${error.message}`))
      .finally(() => {
        this.pass = undefined;
        if (!this.running) return;
        const delay = this.pendingDelayMs !== undefined ? Math.min(this.pendingDelayMs, this.intervalMs) : this.intervalMs;
        this.pendingDelayMs = undefined;
        this.schedule(delay);
      });
  }
}
