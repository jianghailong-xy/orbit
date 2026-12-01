import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import type { SandboxKubeClient } from './kube-client';
import { sandboxKubeClientFromProfile } from './kube-http-client';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import type { ManagedRunnerSandboxGate } from './managed-runner-sandbox-gate';
import { SandboxLifecycle } from './sandbox-lifecycle';
import { RegistryImageResolver, type SandboxImageResolver } from './sandbox-registry';

/** How often the worker takes a step of every sandbox that has one to take. */
export const SANDBOX_POLL_MS = 5_000;
/** Sandboxes visited per pass, and stepped at once within it. */
export const SANDBOX_PASS_BATCH = 100;
const SANDBOX_PASS_CONCURRENCY = 8;

/**
 * The loop that drives sandboxes through their lifecycle (sandbox-lifecycle.ts): one per apiserver, started only while
 * the sandbox switch is on. A pass purges what is due and takes one step of every sandbox with something to do, read
 * from the database, so the first pass after a restart or a deploy picks up every sandbox that was on its way. A
 * create, a wake or a stop kicks a pass at once; otherwise passes run every SANDBOX_POLL_MS. Two apiservers' passes
 * may meet on one sandbox: every step is a compare-and-set, so one moves it and the other finds it moved.
 */
export class SandboxWorker {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private pass?: Promise<void>;
  private again = false;

  constructor(
    readonly lifecycle: SandboxLifecycle,
    private readonly intervalMs = SANDBOX_POLL_MS,
    private readonly log: Pick<Logger, 'error'> = new Logger('SandboxWorker'),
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

  /** One pass: the purges that are due, then one step of each sandbox that has one to take. */
  async drain(): Promise<void> {
    try {
      await this.lifecycle.purgeExpired();
    } catch (error) {
      this.log.error(`sandbox purge pass failed: ${(error as Error).message}`);
    }
    const ids = await this.lifecycle.due(SANDBOX_PASS_BATCH);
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
  lifecycle: SandboxLifecycle;
  worker: SandboxWorker;
}

/**
 * The sandbox lifecycle of this process, built only while the switch is on (managed-runner-sandbox-gate.ts) over an
 * available Kubernetes runtime whose profile has a sandbox section. Anything missing is logged and leaves sandboxes
 * unavailable; the rest of the server is unaffected.
 */
export function createSandboxRuntime(deps: {
  gate: Pick<ManagedRunnerSandboxGate, 'enabled'>;
  runtime: ManagedRunnerRuntime | null | undefined;
  prisma: PrismaClient;
  kubeClient?: (profile: ManagedRunnerProfile) => SandboxKubeClient;
  images?: SandboxImageResolver;
  log?: Pick<Logger, 'error' | 'log'>;
}): SandboxRuntime | null {
  if (!deps.gate.enabled || !deps.runtime?.available) return null;
  const log = deps.log ?? new Logger('Sandboxes');
  const profile = deps.runtime.profile;
  if (profile.backend === 'docker' || !profile.sandbox) {
    log.error('sandboxes are switched on, but the managed runner profile has no sandbox section: sandboxes are unavailable');
    return null;
  }
  try {
    const lifecycle = new SandboxLifecycle(deps.prisma, (deps.kubeClient ?? sandboxKubeClientFromProfile)(profile), profile, deps.images ?? new RegistryImageResolver());
    log.log(`sandboxes are on in ${profile.environmentId} (namespace ${profile.sandbox.context.namespace})`);
    return { lifecycle, worker: new SandboxWorker(lifecycle) };
  } catch (error) {
    log.error(`sandboxes are switched on but unavailable: ${(error as Error).message}`);
    return null;
  }
}

/** Starts the sandbox worker with the module and stops it with the module. */
@Injectable()
export class SandboxWorkerHost implements OnModuleInit, OnModuleDestroy {
  constructor(@Optional() @Inject(SANDBOX_RUNTIME) private readonly runtime: SandboxRuntime | null) {}

  onModuleInit(): void {
    this.runtime?.worker.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.runtime?.worker.stop();
  }
}
