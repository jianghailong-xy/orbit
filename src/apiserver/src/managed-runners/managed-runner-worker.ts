import { Logger } from '@nestjs/common';

import { timeLoopTick, type LoopTick } from '../common/background-loop-metrics';
import type { ManagedRunnerManager, TransientWaitClearance, TransientWaitKind } from './managed-runner-manager';

/** Mappings visited per pass. */
export const MANAGED_RUNNER_PASS_BATCH = 50;

/** Initial fast re-kick delay for transient provisioning/starting waits. */
export const MANAGED_RUNNER_FAST_REKICK_BASE_MS = 500;

/** Maximum elapsed window of fast re-kicks for a single transient wait before falling back to steady-state polling. */
export const MANAGED_RUNNER_FAST_REKICK_MAX_WINDOW_MS = 10_000;

/** How often a wait that can say when it is over (a volume wait: `volumeReady`) is asked. */
export const MANAGED_RUNNER_CLEARANCE_PROBE_MS = 250;

/** How long one such wait is asked before it is left to the fast re-kick and the poll. */
export const MANAGED_RUNNER_CLEARANCE_WINDOW_MS = 60_000;

/** At most this many waits are asked at once; another is left to the fast re-kick and the poll. */
export const MANAGED_RUNNER_CLEARANCE_MAX = 16;

export interface ManagedRunnerWorkerOptions {
  /** Initial fast re-kick delay (default 500 ms). */
  fastRekickBaseMs?: number;
  /** Elapsed window after which a persistent transient wait falls back to `intervalMs` (default 10 000 ms). */
  fastRekickMaxWindowMs?: number;
  /** Clock used for fast re-kick windows and timer ordering (default `Date.now`). */
  now?: () => number;
  /** How often a clearance is asked (default 250 ms). */
  clearanceProbeMs?: number;
  /** How long one wait's clearance is asked (default 60 000 ms). */
  clearanceWindowMs?: number;
}

interface FastWaitState {
  kind: TransientWaitKind;
  startedAt: number;
  attempts: number;
}

/** A wait whose clearance is being asked: until `until`, then kept unasked until the mapping reports another wait. */
interface ClearanceWatch {
  manager: ManagedRunnerManager;
  kind: TransientWaitKind;
  cleared: TransientWaitClearance;
  until: number;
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
 * Clearance probes (the PVC-Bound re-kick): a wait that comes with a cheap read of whether it is over — an unbound
 * PVC or an unreadable PV, read by `volumeReady` — is asked every `clearanceProbeMs` for up to `clearanceWindowMs`,
 * whatever the passes do. The moment it holds, its mapping is expedited: reconciled before anything else, by the pass
 * in flight between two of its mappings or by one started at once, never after a backoff delay or a whole pass over
 * every READY runner. Measured before this (cold-start-after-phases-1-4.md), the Pod came 4.4-7.3 s after its PV
 * was ready.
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
  /** The waits whose clearance is asked, by mapping. */
  private readonly clearances = new Map<string, ClearanceWatch>();
  private probeTimer?: ReturnType<typeof setTimeout>;
  private probing = false;
  /** Mappings whose wait has cleared: driven first, by the pass in flight or the next one, started at once. */
  private readonly expedited = new Map<string, ManagedRunnerManager>();

  private readonly managers: readonly ManagedRunnerManager[];
  private readonly fastRekickBaseMs: number;
  private readonly fastRekickMaxWindowMs: number;
  private readonly clearanceProbeMs: number;
  private readonly clearanceWindowMs: number;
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
    this.clearanceProbeMs = options.clearanceProbeMs ?? MANAGED_RUNNER_CLEARANCE_PROBE_MS;
    this.clearanceWindowMs = options.clearanceWindowMs ?? MANAGED_RUNNER_CLEARANCE_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
    for (const m of this.managers) {
      if (!Object.isExtensible(m)) continue;
      const previous = m.onTransientWait;
      m.onTransientWait = (id, kind, cleared) => {
        previous?.(id, kind, cleared);
        this.activePassWaits?.set(id, kind);
        if (cleared) this.watchClearance(m, id, kind, cleared);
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
    if (this.probeTimer) clearTimeout(this.probeTimer);
    this.probeTimer = undefined;
    this.clearances.clear();
    this.expedited.clear();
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
    await timeLoopTick('managed_runner_worker', (tick) => this.runPass(tick));
  }

  private async runPass(tick: LoopTick): Promise<void> {
    const passWaits = new Map<string, TransientWaitKind>();
    this.activePassWaits = passWaits;
    try {
      await this.drainExpedited(tick);
      // The sweep reads every sleeping runner, whatever its host: once a pass is enough.
      try {
        await this.managers[0].sweepDemand();
      } catch (error) {
        tick.failed();
        this.log.error(`managed runner demand sweep failed: ${(error as Error).message}`);
      }
      if (this.managers.length === 1) {
        await this.drainOne(this.managers[0], tick);
        await this.drainExpedited(tick);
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
          await this.drainOne(manager, tick);
        } catch (error) {
          const { clusterKey, namespace } = manager.backend.location;
          tick.failed();
          this.log.error(`managed runner pass failed on ${clusterKey}/${namespace}: ${(error as Error).message}`);
        }
      }
      await this.drainExpedited(tick);
    } finally {
      this.activePassWaits = undefined;
      this.applyTransientWaits(passWaits);
    }
  }

  private async drainOne(manager: ManagedRunnerManager, tick: LoopTick): Promise<void> {
    for (const id of await manager.dueMappings(MANAGED_RUNNER_PASS_BATCH)) {
      // A wait that cleared while this pass went round goes before the rest of it.
      await this.drainExpedited(tick);
      await this.reconcileOne(manager, id, tick);
    }
    // A deleted instance of a mapping no pass drives, held for a stop report that will never come.
    try {
      await manager.releaseAbandonedStopReports();
    } catch (error) {
      this.log.error(`managed runner abandoned stop reports: ${(error as Error).message}`);
    }
    // The pool of blank volumes, where the profile keeps one, after the mappings: a fill never delays a runner.
    await this.drainExpedited(tick);
    try {
      await manager.replenishVolumePool?.();
    } catch (error) {
      tick.failed();
      this.log.error(`managed runner volume pool: ${(error as Error).message}`);
    }
  }

  /** The expedited mappings, each once, until none is left. */
  private async drainExpedited(tick: LoopTick): Promise<void> {
    for (let next = this.expedited.entries().next(); !next.done; next = this.expedited.entries().next()) {
      const [id, manager] = next.value;
      this.expedited.delete(id);
      await this.reconcileOne(manager, id, tick);
    }
  }

  private async reconcileOne(manager: ManagedRunnerManager, id: string, tick: LoopTick): Promise<void> {
    tick.handled(1);
    try {
      await manager.reconcile(id);
    } catch (error) {
      this.log.error(`managed runner ${id}: pass failed: ${(error as Error).message}`);
    }
  }

  /** Ask whether `id`'s wait is over, from now for `clearanceWindowMs`, or on with its window if it is the same wait. */
  private watchClearance(manager: ManagedRunnerManager, id: string, kind: TransientWaitKind, cleared: TransientWaitClearance): void {
    if (!this.running) return;
    const current = this.clearances.get(id);
    if (current?.kind === kind) {
      current.cleared = cleared;
    } else {
      if (!current && this.clearances.size >= MANAGED_RUNNER_CLEARANCE_MAX) return;
      this.clearances.set(id, { manager, kind, cleared, until: this.now() + this.clearanceWindowMs });
    }
    this.scheduleProbe();
  }

  private scheduleProbe(): void {
    if (!this.running || this.probeTimer || this.probing) return;
    const now = this.now();
    if (![...this.clearances.values()].some((watch) => watch.until > now)) return;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined;
      void this.probe();
    }, this.clearanceProbeMs);
    this.probeTimer.unref(); // never what keeps a process alive
  }

  /** One round of asking: each wait still in its window, at once; a cleared one is expedited. */
  private async probe(): Promise<void> {
    this.probing = true;
    try {
      const now = this.now();
      await Promise.all([...this.clearances].filter(([, watch]) => watch.until > now).map(async ([id, watch]) => {
        let clear = false;
        try {
          clear = await watch.cleared();
        } catch {
          // No answer is not an answer: asked again next round, and the passes go on as ever.
        }
        if (!clear || this.clearances.get(id) !== watch) return;
        this.clearances.delete(id);
        this.expedite(watch.manager, id);
      }));
    } finally {
      this.probing = false;
      this.scheduleProbe();
    }
  }

  /** Drive `id` before anything else: in the pass in flight between two of its mappings, or in one started now. */
  private expedite(manager: ManagedRunnerManager, id: string): void {
    if (!this.running) return;
    this.expedited.set(id, manager);
    if (!this.pass) this.kick();
  }

  private applyTransientWaits(waits: Map<string, TransientWaitKind>): void {
    for (const id of [...this.fastWaits.keys()]) {
      if (!waits.has(id)) this.fastWaits.delete(id);
    }
    // A mapping that went on, or now waits on something else, is asked no more.
    for (const [id, watch] of [...this.clearances]) {
      if (waits.get(id) !== watch.kind) this.clearances.delete(id);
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
        const delay = this.expedited.size > 0 ? 0
          : this.pendingDelayMs !== undefined ? Math.min(this.pendingDelayMs, this.intervalMs) : this.intervalMs;
        this.pendingDelayMs = undefined;
        this.schedule(delay);
      });
  }
}
