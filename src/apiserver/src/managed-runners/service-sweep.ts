import type { Server } from 'node:http';

import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost, type ModuleRef } from '@nestjs/core';
import type { Prisma, PrismaClient } from '@prisma/client';

import { serviceKubeClientFromProfile } from './kube-http-client';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { RegistryImageResolver } from './sandbox-registry';
import type { SandboxRuntime } from './sandbox-worker';
import { ServiceLifecycle } from './service-lifecycle';

export const SERVICE_LIFECYCLE = Symbol('SERVICE_LIFECYCLE');

const POLL_MS = 5_000;
const log = new Logger('HostedServices');

export function createServiceLifecycle(
  prisma: PrismaClient,
  runtime: ManagedRunnerRuntime | null,
  sandboxes: SandboxRuntime | null,
  enabled: boolean,
  allowlist: string | undefined,
  moduleRef: Pick<ModuleRef, 'get'>,
): ServiceLifecycle | null {
  if (!runtime?.available) return null;
  const profile = runtime.profile;
  if (profile.backend === 'docker' || !profile.services || !profile.sandbox || !sandboxes) return null;
  try {
    return new ServiceLifecycle(prisma, serviceKubeClientFromProfile(profile), sandboxes.lifecycle.kube,
      profile.sandbox, profile.environmentId, new RegistryImageResolver(), {
        enabled: enabled && !!profile.sandbox.preview,
        allowlist: new Set((allowlist ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean)),
        notify: async (accountId, { serviceId, kind, title, message }) => {
          const { PushService } = await import('../push/push.service.js');
          const sent = await moduleRef.get(PushService, { strict: false }).notifyOwner(accountId, { title, message, priority: 'normal' });
          if (!sent.delivered) log.warn(`The ${kind} notice of hosted service ${serviceId} reached no device: ${sent.reason}.`);
        },
      });
  } catch {
    log.error('The hosted services Kubernetes client is unavailable.');
    return null;
  }
}

/** No session, idle or TTL sweep. Each pass visits live Pods, incomplete work, crash loops due a retry, stops not yet told, volumes to delete and disabled accounts. */
export class ServiceSweep {
  constructor(private readonly lifecycle: ServiceLifecycle) {}

  async sweep(): Promise<void> {
    const { db, deploymentId } = this.lifecycle;
    const where = {
      deploymentId,
      deletedAt: null,
      OR: [
        { state: { notIn: ['STOPPED', 'FAILED', 'CRASH_LOOP'] } },
        { state: 'CRASH_LOOP', nextRetryAt: { lte: this.lifecycle.now() } },
        { state: { in: ['STOPPED', 'FAILED', 'CRASH_LOOP'] }, stopNoticeAt: null },
        { retiredPvcNames: { isEmpty: false } },
        { account: { user: { disabledAt: { not: null } } } },
        { stopReason: { in: ['ACCOUNT_DISABLED', 'ACCOUNT_DELETED'] } },
      ],
    } satisfies Prisma.ManagedServiceWhereInput;
    const rows = await db.managedService.findMany({
      where, orderBy: [{ queuedAt: 'asc' }, { createdAt: 'asc' }], select: { id: true },
    });
    const active = new Set<Promise<void>>();
    for (const { id } of rows) {
      const step = this.lifecycle.advance(id).catch(() => {
        log.error(`Hosted service ${id} could not be reconciled. The next sweep will retry it.`);
      }).finally(() => active.delete(step));
      active.add(step);
      if (active.size === 4) await Promise.race(active);
    }
    await Promise.all(active);
  }
}

@Injectable()
export class ServiceSweepHost implements OnApplicationBootstrap, OnModuleDestroy {
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private pass?: Promise<void>;

  constructor(
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly lifecycle: ServiceLifecycle | null,
    @Optional() private readonly adapterHost?: HttpAdapterHost,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.lifecycle) return;
    const sweep = new ServiceSweep(this.lifecycle);
    const run = () => {
      if (this.closed) return;
      this.pass = sweep.sweep()
        .catch(() => log.error('The hosted services sweep failed.'))
        .finally(() => {
          if (this.closed) return;
          this.timer = setTimeout(run, POLL_MS);
          this.timer.unref();
        });
    };
    const server = this.adapterHost?.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server || server.listening) run();
    else server.once('listening', run);
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    await this.pass;
  }
}
