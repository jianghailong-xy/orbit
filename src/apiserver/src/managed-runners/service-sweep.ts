import type { Server } from 'node:http';

import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost, type ModuleRef } from '@nestjs/core';
import type { Prisma, PrismaClient } from '@prisma/client';

import { serviceKubeClientFromProfile } from './kube-http-client';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { RegistryImageResolver } from './sandbox-registry';
import type { SandboxRuntime } from './sandbox-worker';
import { S3ServiceBackupBucket, type ServiceBackupConfig } from './service-backup-bucket';
import { SERVICE_BACKUPS, ServiceBackups } from './service-backups';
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
  backups = false,
): ServiceLifecycle | null {
  if (!runtime?.available) return null;
  const profile = runtime.profile;
  if (profile.backend === 'docker' || !profile.services || !profile.sandbox || !sandboxes) return null;
  try {
    return new ServiceLifecycle(prisma, serviceKubeClientFromProfile(profile), sandboxes.lifecycle.kube,
      profile.sandbox, profile.environmentId, new RegistryImageResolver(), {
        enabled: enabled && !!profile.sandbox.preview,
        backups,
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

/** Null while hosted services are off, or the bucket's settings are not there. */
export function createServiceBackups(lifecycle: ServiceLifecycle | null, config: ServiceBackupConfig | null): ServiceBackups | null {
  return lifecycle && config ? new ServiceBackups(lifecycle, new S3ServiceBackupBucket(config)) : null;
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
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly passes = new Map<string, Promise<void>>();

  constructor(
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly lifecycle: ServiceLifecycle | null,
    @Optional() private readonly adapterHost?: HttpAdapterHost,
    @Optional() @Inject(SERVICE_BACKUPS) private readonly backups: ServiceBackups | null = null,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.lifecycle) return;
    const sweep = new ServiceSweep(this.lifecycle);
    const loop = (what: string, work: () => Promise<void>) => {
      if (this.closed) return;
      this.passes.set(what, work()
        .catch(() => log.error(`The ${what} sweep failed.`))
        .finally(() => {
          if (this.closed) return;
          const timer = setTimeout(() => { this.timers.delete(timer); loop(what, work); }, POLL_MS);
          timer.unref();
          this.timers.add(timer);
        }));
    };
    const run = () => {
      loop('hosted services', () => sweep.sweep());
      // Its own loop, so that neither waits for the other.
      if (this.backups) loop('service backups', () => this.backups!.sweep());
    };
    const server = this.adapterHost?.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server || server.listening) run();
    else server.once('listening', run);
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    await this.backups?.close();
    await Promise.all(this.passes.values());
  }
}
