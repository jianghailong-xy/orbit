import type { Server } from 'node:http';

import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost, type ModuleRef } from '@nestjs/core';
import type { Prisma, PrismaClient } from '@prisma/client';

import {
  accountOwnerUserIds,
  decideServiceBilling,
  LIMIT_STOPPED_SERVICE_REASONS,
  SERVICE_STOPPABLE_STATES,
  serviceBillingWarningNotice,
} from '../accounts/billing-running';
import { billingEnabled } from '../accounts/billing-switch';
import { ACCOUNT_OFF } from '../auth/disabled-accounts';
import { fanOutBillingNotices } from '../email/email-outbox';
import { serviceKubeClientFromProfile } from './kube-http-client';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { RegistryImageResolver } from './sandbox-registry';
import { BILLING_IDLE_EMAIL_SWEEP_EVERY_MS } from './sandbox-sweep';
import type { SandboxRuntime } from './sandbox-worker';
import { S3ServiceBackupBucket, type ServiceBackupConfig } from './service-backup-bucket';
import { SERVICE_BACKUPS, ServiceBackups } from './service-backups';
import { HttpCloudflareCustomHostnamesClient } from './service-domain-cloudflare';
import type { ServiceDomainConfig } from './service-domain-config';
import { AuthoritativeServiceDomainDnsResolver } from './service-domain-dns';
import { HttpsServiceDomainProber } from './service-domain-probe';
import { SERVICE_DOMAINS, ServiceDomains } from './service-domains';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';

export const SERVICE_LIFECYCLE = Symbol('SERVICE_LIFECYCLE');
export const SERVICE_BILLING_SWEEP_EVERY_MS = 60_000;

const POLL_MS = 5_000;
const log = new Logger('HostedServices');

export async function deliverServicePushNotice(
  prisma: Pick<PrismaClient, 'account' | 'accountMember'>,
  push: {
    notifyOwner(
      accountId: string,
      notice: { title: string; message: string; priority: 'normal' },
      userId?: string,
    ): Promise<{ delivered: boolean; reason?: string }>;
  },
  accountId: string,
  { serviceId, kind, title, message }: ServiceNotice,
  ownerUserIds?: readonly string[],
  logger: Pick<Logger, 'warn'> = log,
): Promise<void> {
  if (!billingEnabled()) {
    const sent = await push.notifyOwner(accountId, { title, message, priority: 'normal' });
    if (!sent.delivered) logger.warn(`The ${kind} notice of hosted service ${serviceId} reached no device: ${sent.reason}.`);
    return;
  }
  const recipients = ownerUserIds ?? await accountOwnerUserIds(prisma, accountId);
  for (const userId of recipients) {
    const sent = await push.notifyOwner(accountId, { title, message, priority: 'normal' }, userId);
    if (!sent.delivered) logger.warn(`The ${kind} notice of hosted service ${serviceId} reached no device of ${userId}: ${sent.reason}.`);
  }
}

export function createServiceLifecycle(
  prisma: PrismaClient,
  runtime: ManagedRunnerRuntime | null,
  sandboxes: SandboxRuntime | null,
  enabled: boolean,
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
        notify: async (accountId, notice, ownerUserIds) => {
          const { PushService } = await import('../push/push.service.js');
          const push = moduleRef.get(PushService, { strict: false });
          await deliverServicePushNotice(prisma, push, accountId, notice, ownerUserIds, log);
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

/** Null while hosted services are off, or Cloudflare settings are not configured (§7). */
export function createServiceDomains(
  lifecycle: ServiceLifecycle | null,
  config: ServiceDomainConfig | null,
  moduleRef: Pick<ModuleRef, 'get'>,
  publicOrigin?: string,
): ServiceDomains | null {
  if (!lifecycle?.enabled || !config) return null;
  const reservedDomains: string[] = [];
  if (publicOrigin) {
    try {
      reservedDomains.push(new URL(publicOrigin).hostname);
    } catch {
      // Ignore malformed PUBLIC_ORIGIN.
    }
  }
  return new ServiceDomains(
    lifecycle,
    config,
    new AuthoritativeServiceDomainDnsResolver(),
    new HttpCloudflareCustomHostnamesClient(config.cloudflareZoneId, config.cloudflareApiToken),
    new HttpsServiceDomainProber(),
    {
      reservedDomains,
      notifyAdmins: async (title, message) => {
        const { PushService } = await import('../push/push.service.js');
        const push = moduleRef.get(PushService, { strict: false });
        const admins = await lifecycle.db.user.findMany({
          where: { role: 'ADMIN', disabledAt: null },
          select: { id: true },
        });
        for (const admin of admins) {
          await push.notifyOwner(admin.id, { title, message, priority: 'normal' }, admin.id)
            .catch(() => undefined);
        }
      },
    },
  );
}

/** No session, idle or TTL sweep. Each pass visits billing limits (once a minute on the host), live Pods, incomplete work, crash loops due a retry, stops not yet told, volumes to delete and disabled accounts. */
export class ServiceSweep {
  private lastBillingAt?: number;
  private lastIdleEmailSweepAt?: number;

  constructor(
    private readonly lifecycle: ServiceLifecycle,
    private readonly billingEveryMs = 0,
  ) {}

  /** With billing off no limit holds: what billing stopped while it was on starts again, and nothing else is looked at. */
  private async restartAfterBilling(): Promise<void> {
    const { db, deploymentId } = this.lifecycle;
    const stopped = await db.managedService.findMany({
      where: { deploymentId, deletedAt: null, state: 'STOPPED', stopReason: { in: [...LIMIT_STOPPED_SERVICE_REASONS] } },
      select: { id: true },
    });
    for (const { id } of stopped) {
      await this.lifecycle.restartForBilling(id)
        .catch(() => log.error(`Hosted service ${id} could not be restarted after billing was switched off. The next sweep will retry it.`));
    }
  }

  async sweepBilling(): Promise<void> {
    if (!billingEnabled()) return this.restartAfterBilling();
    const { db, deploymentId } = this.lifecycle;
    const now = this.lifecycle.now();
    const checkIdleEmail = this.lastIdleEmailSweepAt === undefined
      || Math.abs(now.getTime() - this.lastIdleEmailSweepAt) >= BILLING_IDLE_EMAIL_SWEEP_EVERY_MS;
    if (checkIdleEmail) this.lastIdleEmailSweepAt = now.getTime();
    const [services, tracked] = await Promise.all([
      db.managedService.findMany({
        where: {
          deploymentId,
          deletedAt: null,
          OR: [
            { state: { in: [...SERVICE_STOPPABLE_STATES] } },
            { state: 'STOPPED', stopReason: { in: [...LIMIT_STOPPED_SERVICE_REASONS] } },
          ],
        },
        select: { accountId: true },
        distinct: ['accountId'],
      }),
      db.billingLimitState.findMany({
        where: {
          OR: [
            { serviceWarned3dAt: { not: null } },
            { serviceWarned30mAt: { not: null } },
            { serviceStoppedAt: { not: null } },
            { serviceRecordedWarned3dAt: { not: null } },
            { serviceRecordedWarned30mAt: { not: null } },
            { serviceRecordedStoppedAt: { not: null } },
            ...(checkIdleEmail ? [{ emailArmedAt: { not: null } }] : []),
          ],
        },
        select: { accountId: true },
      }),
    ]);
    const accountIds = [...new Set([...services, ...tracked].map((r) => r.accountId))];
    for (const accountId of accountIds) {
      try {
        const decision = await decideServiceBilling(db, deploymentId, accountId, this.lifecycle.enabled, now);
        if (decision.action === 'stop') {
          for (const id of decision.serviceIds) {
            await this.lifecycle.stopForBilling(id, decision.stopReason)
              .catch(() => log.error(`Hosted service ${id} could not be stopped for billing. The next sweep will retry it.`));
          }
        } else if (decision.action === 'warn') {
          await this.lifecycle.notify(
            accountId,
            serviceBillingWarningNotice(
              decision.services, decision.kind, decision.leftMillicoreMs, decision.rateCpu, decision.depletionReason,
            ),
          );
        } else if (decision.action === 'restart') {
          for (const id of decision.serviceIds) {
            await this.lifecycle.restartForBilling(id)
              .catch(() => log.error(`Hosted service ${id} could not be restarted after grant. The next sweep will retry it.`));
          }
        }
      } catch {
        log.error(`Hosted service billing sweep failed for account ${accountId}. The next sweep will retry it.`);
      }
    }
    await fanOutBillingNotices(db, now).catch(() =>
      log.warn('Hosted service billing email fan-out failed. The next sweep will retry it.'),
    );
  }

  async sweep(): Promise<void> {
    const nowMs = this.lifecycle.now().getTime();
    if (this.billingEveryMs <= 0 || this.lastBillingAt === undefined || Math.abs(nowMs - this.lastBillingAt) >= this.billingEveryMs) {
      this.lastBillingAt = nowMs;
      await this.sweepBilling();
    }
    const { db, deploymentId } = this.lifecycle;
    const where = {
      deploymentId,
      deletedAt: null,
      OR: [
        { state: { notIn: ['STOPPED', 'FAILED', 'CRASH_LOOP'] } },
        { state: 'CRASH_LOOP', nextRetryAt: { lte: this.lifecycle.now() } },
        { state: { in: ['STOPPED', 'FAILED', 'CRASH_LOOP'] }, stopNoticeAt: null },
        { retiredPvcNames: { isEmpty: false } },
        { account: ACCOUNT_OFF },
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
    @Optional() @Inject(SERVICE_DOMAINS) private readonly domains: ServiceDomains | null = null,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.lifecycle) return;
    const sweep = new ServiceSweep(this.lifecycle, SERVICE_BILLING_SWEEP_EVERY_MS);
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
      if (this.domains) loop('service domains', () => this.domains!.sweep());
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
