import type { Server } from 'node:http';

import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost, type ModuleRef } from '@nestjs/core';
import type { PrismaClient } from '@prisma/client';

import { timeLoopTick, type LoopTick } from '../common/background-loop-metrics';
import type { SandboxKubeClient } from './kube-client';
import { MacHosts } from './mac-sandbox-hosts';
import { sandboxKubeClientFromProfile } from './kube-http-client';
import type { ManagedRunnerPreviewGate } from './managed-runner-preview-gate';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import type { ManagedRunnerSandboxGate } from './managed-runner-sandbox-gate';
import { SandboxLifecycle } from './sandbox-lifecycle';
import { SandboxReadiness } from './sandbox-readiness';
import { buildWindowsCanaryPod } from './managed-sandbox-pods';
import { RegistryImageResolver, type SandboxImageResolver } from './sandbox-registry';
import { SANDBOX_SWEEP_EVERY_MS, SandboxSweep, type SandboxNotifier } from './sandbox-sweep';

/** How often the worker takes a step of every sandbox that has one to take. */
export const SANDBOX_POLL_MS = 5_000;
/** Sandboxes visited per pass, and stepped at once within it. */
export const SANDBOX_PASS_BATCH = 100;
const SANDBOX_PASS_CONCURRENCY = 8;

/**
 * The loop that drives sandboxes through their lifecycle (sandbox-lifecycle.ts): one per apiserver, started whenever
 * managed runners are on with a sandbox section in the profile, the switch on or off. A pass purges what is due and
 * takes one step of every sandbox with something to do, read from the database, so the first pass after a restart or a
 * deploy picks up every sandbox that was on its way; once a minute it runs the sweep first (sandbox-sweep.ts). A
 * create, a wake or a stop kicks a pass at once; otherwise passes run every SANDBOX_POLL_MS. Two apiservers' passes
 * may meet on one sandbox: every step is a compare-and-set, so one moves it and the other finds it moved.
 */
export class SandboxWorker {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private pass?: Promise<void>;
  private again = false;
  private lastSweepAt = 0;

  constructor(
    readonly lifecycle: SandboxLifecycle,
    private readonly intervalMs = SANDBOX_POLL_MS,
    private readonly log: Pick<Logger, 'error'> = new Logger('SandboxWorker'),
    readonly sweep: SandboxSweep | null = null,
    private readonly sweepEveryMs = SANDBOX_SWEEP_EVERY_MS,
  ) {
    lifecycle.onChange = () => this.kick();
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
    await this.pass;
  }

  /** Something changed: pass now rather than at the next interval. */
  kick(): void {
    if (!this.running) return;
    if (this.pass) {
      this.again = true;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.tick();
  }

  /**
   * One pass: the sweep when a minute has passed, the purges that are due, a pass over the no-room queue when one is
   * due, then one step of each sandbox that has one to take. `stop` waits for it, so an apiserver that is draining
   * finishes its queue pass and clears the lease before its worker stops (§16.3).
   */
  async drain(): Promise<void> {
    await timeLoopTick('sandbox_worker', (tick) => this.runPass(tick));
  }

  private async runPass(tick: LoopTick): Promise<void> {
    if (this.sweep && Date.now() - this.lastSweepAt >= this.sweepEveryMs) {
      this.lastSweepAt = Date.now();
      try {
        await this.sweep.sweep();
      } catch (error) {
        tick.failed();
        this.log.error(`sandbox sweep failed, tried again in a minute: ${(error as Error).message}`);
      }
    }
    try {
      await this.lifecycle.purgeExpired();
    } catch (error) {
      tick.failed();
      this.log.error(`sandbox purge pass failed: ${(error as Error).message}`);
    }
    try {
      // The no-room queue (§16.3): a pass over the queued sandboxes when one is due and no other apiserver is making one.
      await this.lifecycle.queuePass();
    } catch (error) {
      tick.failed();
      this.log.error(`sandbox queue pass failed, tried again on the next pass: ${(error as Error).message}`);
    }
    const ids = await this.lifecycle.due(SANDBOX_PASS_BATCH);
    tick.handled(ids.length);
    let next = 0;
    const lane = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        try {
          await this.lifecycle.advance(id);
        } catch (error) {
          this.log.error(`sandbox ${id}: step failed, tried again on the next pass: ${(error as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SANDBOX_PASS_CONCURRENCY, ids.length) }, lane));
  }

  private tick(): void {
    if (!this.running || this.pass) return;
    this.pass = this.drain()
      .catch((error: Error) => this.log.error(`sandbox pass failed: ${error.message}`))
      .finally(() => {
        this.pass = undefined;
        if (!this.running) return;
        const delay = this.again ? 0 : this.intervalMs;
        this.again = false;
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.tick();
        }, delay);
        this.timer.unref(); // never what keeps a process alive
      });
  }
}

/** The DI token of the sandbox lifecycle and its worker: null while sandboxes are off or unavailable. */
export const SANDBOX_RUNTIME = Symbol('SANDBOX_RUNTIME');

/**
 * The DI token of the sandbox client's constructor. Production does not provide it, and the module uses
 * `sandboxKubeClientFromProfile`; a test provides a fake.
 */
export const SANDBOX_KUBE_CLIENT_FACTORY = Symbol('SANDBOX_KUBE_CLIENT_FACTORY');

export interface SandboxRuntime {
  /** The switch: off, no create or wake is accepted, and the sweep stops what still runs and purges on the clock. */
  enabled: boolean;
  lifecycle: SandboxLifecycle;
  /** Runtime readiness (§3); null while the switch is off. */
  readiness: SandboxReadiness | null;
  sweep: SandboxSweep;
  worker: SandboxWorker;
}

/**
 * The sandbox lifecycle of this process, over an available Kubernetes runtime whose profile has a sandbox section.
 * Built whether the switch (managed-runner-sandbox-gate.ts) is on or off, since the sweep runs whenever managed
 * runners are on (§3): off, it accepts no create or wake, stops every sandbox still running (SWITCHED_OFF) and purges
 * stopped ones on their date. A profile without a sandbox section has none; with the switch on that is logged. Anything
 * else missing is logged and leaves sandboxes unavailable; the rest of the server is unaffected.
 */
export function createSandboxRuntime(deps: {
  gate: Pick<ManagedRunnerSandboxGate, 'enabled'>;
  /** The preview switch; absent, previews are off. */
  previewGate?: Pick<ManagedRunnerPreviewGate, 'enabled'>;
  runtime: ManagedRunnerRuntime | null | undefined;
  prisma: PrismaClient;
  kubeClient?: (profile: ManagedRunnerProfile) => SandboxKubeClient;
  images?: SandboxImageResolver;
  notifier?: SandboxNotifier;
  log?: Pick<Logger, 'error' | 'log'>;
}): SandboxRuntime | null {
  if (!deps.runtime?.available) return null;
  const log = deps.log ?? new Logger('Sandboxes');
  const profile = deps.runtime.profile;
  const enabled = deps.gate.enabled;
  if (profile.backend === 'docker' || !profile.sandbox) {
    if (enabled) log.error('sandboxes are switched on, but the managed runner profile has no sandbox section: sandboxes are unavailable');
    return null;
  }
  try {
    const kube = (deps.kubeClient ?? sandboxKubeClientFromProfile)(profile);
    const macs = new MacHosts(profile.sandbox.macos);
    const readiness = enabled ? new SandboxReadiness(deps.prisma, kube, profile.sandbox, profile.environmentId, { windowsCanaryPod: buildWindowsCanaryPod, macs }) : null;
    const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, deps.images ?? new RegistryImageResolver(), { enabled, macs, previewsEnabled: deps.previewGate?.enabled ?? false, ...(readiness ? { readiness } : {}) });
    const sweep = new SandboxSweep(deps.prisma, kube, lifecycle, readiness, { notifier: deps.notifier });
    log.log(enabled
      ? `sandboxes are on in ${profile.environmentId} (namespace ${profile.sandbox.context.namespace})`
      : `sandboxes are off in ${profile.environmentId}: the sweep stops any still running and purges stopped ones on their date`);
    return { enabled, lifecycle, readiness, sweep, worker: new SandboxWorker(lifecycle, SANDBOX_POLL_MS, undefined, sweep) };
  } catch (error) {
    log.error(`sandboxes are unavailable in ${profile.environmentId}: ${(error as Error).message}`);
    return null;
  }
}

/**
 * The sweep's notices (§6), as turns of the session a sandbox runs for, keyed so that a notice given twice is one turn
 * (`createTurn`'s idempotency): written into the running turn when the runtime can steer one, as a background job's
 * exit is, and queued as the next turn otherwise. A session that has ended or is gone is not told.
 */
export function sandboxSessionNotifier(moduleRef: Pick<ModuleRef, 'get'>): SandboxNotifier {
  return {
    async tell(accountId, sessionId, key, text) {
      const { SessionsService, SessionNotSendable } = await import('../sessions/sessions.service.js');
      try {
        await moduleRef.get(SessionsService, { strict: false }).createTurn(accountId, sessionId, { clientTurnId: key, content: text, intent: 'NEXT_TURN' }, { steerIfLive: true });
      } catch (error) {
        if (error instanceof NotFoundException || error instanceof SessionNotSendable || error instanceof BadRequestException) return;
        throw error;
      }
    },
    async tellOwner(accountId, userId, { title, message }) {
      const { PushService } = await import('../push/push.service.js');
      await moduleRef.get(PushService, { strict: false }).notifyOwner(accountId, { title, message, priority: 'normal' }, userId);
    },
  };
}

/**
 * Starts the sandbox worker once this process's HTTP server listens, and stops it with the module. Not sooner: the
 * first pass runs the readiness canary and may make sandbox Pods, and for each of them the cluster calls the admission
 * webhook this same server serves (docs/sandbox-design.md §4.3), which with one apiserver nothing else answers. A
 * process with no HTTP server (an application context) starts it at bootstrap.
 */
@Injectable()
export class SandboxWorkerHost implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null,
    @Optional() private readonly adapterHost?: HttpAdapterHost,
  ) {}

  onApplicationBootstrap(): void {
    const worker = this.runtime?.worker;
    if (!worker) return;
    // `app.listen` runs this hook before it listens, so waiting here would hold the listen back: the event starts it.
    const server = this.adapterHost?.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server || server.listening) worker.start();
    else server.once('listening', () => worker.start());
  }

  async onModuleDestroy(): Promise<void> {
    // Asked before the worker's stop, which waits for a pass that may itself be waiting for a canary.
    const canaries = this.runtime?.readiness?.stop();
    await this.runtime?.worker.stop();
    await canaries;
  }
}
