import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  ManagedSandboxRoute,
  ManagedService,
  ManagedServiceDomain,
  ManagedServiceDomainState,
  ManagedServiceDomainVia,
  Prisma,
} from '@prisma/client';

import { ACCOUNT_OFF } from '../auth/disabled-accounts';
import { accountPreviewHost } from '../preview/preview-domain';
import { withTransactionRetry, loggedRetry } from '../common/transaction-retry';
import type { ServiceComponent } from './service-components';
import type { ServiceDomainConfig } from './service-domain-config';
import type { CloudflareCustomHostnamesClient } from './service-domain-cloudflare';
import {
  inspectServiceDomainDns,
  type ServiceDomainDnsCause,
  type ServiceDomainDnsInspection,
  type ServiceDomainDnsResolver,
} from './service-domain-dns';
import {
  findServiceAddressVariables,
  parseServiceDomainHost,
  serviceDomainTxtToken,
  splitDomainHost,
  type ServiceAddressVariable,
} from './service-domain-host';
import { computeDomainCheckProof, type ServiceDomainProber } from './service-domain-probe';
import type { ServiceLifecycle } from './service-lifecycle';

export const SERVICE_DOMAINS = Symbol('SERVICE_DOMAINS');
export const SERVICE_DOMAINS_OFF = 'SERVICE_DOMAINS_OFF';

/** Poll intervals from docs/app-domains-design.md §4.2. */
export const DOMAIN_WAITING_FAST_MS = 60_000;          // 1 minute during the first hour
export const DOMAIN_WAITING_FAST_WINDOW_MS = 60 * 60_000; // 1 hour
export const DOMAIN_WAITING_SLOW_MS = 10 * 60_000;     // 10 minutes after the first hour
export const DOMAIN_PROVISIONING_POLL_MS = 60_000;     // 1 minute while getting certificate
export const DOMAIN_LIVE_POLL_MS = 60 * 60_000;        // 1 hour while Live
export const DOMAIN_PROBE_OUTAGE_RETRY_MS = 5 * 60_000; // 5 minutes after a no-answer outage while Live
export const DOMAIN_CHANGED_POLL_MS = 10 * 60_000;     // 10 minutes while DNS changed (within 7 days)
export const DOMAIN_MISMATCH_CONFIRM_MS = 60_000;      // 1 minute re-check before saying DNS changed
export const DOMAIN_SEVEN_DAYS_MS = 7 * 24 * 60 * 60_000; // 7 days before pausing / cleanup
export const DOMAIN_CF_DELETE_RETRY_MS = 60_000;       // 1 minute retry for Cloudflare deletion
/** Notify administrators when the server reaches 80 active custom hostnames (§7). */
export const DOMAIN_ADMIN_WARNING_THRESHOLD = 80;

const logger = new Logger('ServiceDomains');

export interface ServiceDomainRecordView {
  type: 'CNAME' | 'A' | 'TXT';
  name: string;
  fullName: string;
  value: string;
  verified: boolean;
}

export interface ServiceDomainFoundView {
  cause: ServiceDomainDnsCause | 'CLOUDFLARE_ERROR' | 'PROBE_FAILED' | 'DNS_MOVED_APP' | null;
  message: string | null;
  records?: string[];
  extraRecordsToDelete?: string[];
  caaAllowed?: string[];
  caaAdd?: string[];
  nameservers?: string[];
  dnsProvider?: string | null;
  dnsProviderName?: string | null;
  routingVerified?: boolean;
  txtVerified?: boolean;
  cloudflareErrors?: string[];
  probeError?: string | null;
}

export interface ServiceDomainView {
  host: string | null;
  apex: string | null;
  isBare: boolean;
  via: 'cloudflare' | 'entry' | null;
  state: ManagedServiceDomainState;
  /** 'READY' when state is LIVE on a private app (§4.5). */
  displayState: ManagedServiceDomainState | 'READY';
  records: ServiceDomainRecordView[];
  found: ServiceDomainFoundView | null;
  checkedAt: string | null;
  nextCheckAt: string | null;
  liveAt: string | null;
  changedAt: string | null;
  previousHost: string | null;
  addressVariables: ServiceAddressVariable[];
  canRevertVariables: boolean;
  slowInMainlandChina?: true;
}

interface StoredPreviousVariables {
  wasRunning: boolean;
  updatedAt: string;
  entries: Array<{ component: string; name: string; oldValue: string; newValue: string }>;
}

export type AdminNotifyFn = (title: string, message: string) => Promise<void>;

export interface ServiceDomainsOptions {
  reservedDomains?: readonly string[];
  notifyAdmins?: AdminNotifyFn;
}

export function domainViaToString(via: ManagedServiceDomainVia | null | undefined): 'cloudflare' | 'entry' | null {
  if (via === 'CLOUDFLARE') return 'cloudflare';
  if (via === 'ENTRY') return 'entry';
  return null;
}

export function stringToDomainVia(via: 'cloudflare' | 'entry'): ManagedServiceDomainVia {
  return via === 'entry' ? 'ENTRY' : 'CLOUDFLARE';
}

function parseFoundJson(raw: unknown): ServiceDomainFoundView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as ServiceDomainFoundView;
}

function parsePreviousVariables(raw: unknown): StoredPreviousVariables | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Partial<StoredPreviousVariables>;
  if (!Array.isArray(obj.entries) || obj.entries.length === 0) return null;
  return {
    wasRunning: Boolean(obj.wasRunning),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
    entries: obj.entries.filter(
      (e): e is StoredPreviousVariables['entries'][number] =>
        Boolean(e && typeof e.component === 'string' && typeof e.name === 'string'
          && typeof e.oldValue === 'string' && typeof e.newValue === 'string'),
    ),
  };
}

function foundFromDns(
  dns: ServiceDomainDnsInspection,
  extra: Partial<ServiceDomainFoundView> = {},
): ServiceDomainFoundView {
  return {
    cause: extra.cause !== undefined ? extra.cause : dns.cause,
    message: extra.message !== undefined ? extra.message : dns.message,
    ...(dns.records ? { records: dns.records } : {}),
    ...(dns.extraRecordsToDelete ? { extraRecordsToDelete: dns.extraRecordsToDelete } : {}),
    ...(dns.caaAllowed ? { caaAllowed: dns.caaAllowed } : {}),
    ...(dns.caaAdd ? { caaAdd: dns.caaAdd } : {}),
    nameservers: dns.nameservers,
    dnsProvider: dns.dnsProvider?.id ?? null,
    dnsProviderName: dns.dnsProvider?.name ?? null,
    routingVerified: dns.routingVerified,
    txtVerified: dns.txtVerified,
    ...(extra.cloudflareErrors?.length ? { cloudflareErrors: extra.cloudflareErrors } : {}),
    ...(extra.probeError !== undefined ? { probeError: extra.probeError } : {}),
  };
}

/**
 * Manages custom domains for hosted apps: DNS verification, Cloudflare for SaaS custom hostnames,
 * entry allowed-names list, HTTPS liveness probing, state transitions, and §4.4 variable updates.
 *
 * Every database write performed after an external wait (DNS, Cloudflare, HTTPS probe) is fenced on the
 * row's expected `host`, `state`, and `verified` fields so a slow or concurrent check can never apply its
 * result to a removed or replaced domain.
 */
export class ServiceDomains {
  private readonly reservedDomains: string[];

  constructor(
    readonly lifecycle: ServiceLifecycle,
    readonly config: ServiceDomainConfig,
    private readonly dns: ServiceDomainDnsResolver,
    private readonly cloudflare: CloudflareCustomHostnamesClient,
    private readonly prober: ServiceDomainProber,
    private readonly options: ServiceDomainsOptions = {},
  ) {
    const previewDomain = lifecycle.sandbox.preview?.domain;
    this.reservedDomains = [
      ...(previewDomain ? [previewDomain] : []),
      ...(options.reservedDomains ?? []),
    ];
  }

  get db() {
    return this.lifecycle.db;
  }

  now(): Date {
    return this.lifecycle.now();
  }

  private hmacKey(): Buffer {
    const hex = this.lifecycle.sandbox.preview?.hmacKey;
    if (!hex) throw new Error('Preview HMAC key is not configured.');
    return Buffer.from(hex, 'hex');
  }

  /** Computes the expected proof for `GET https://<host>/.orbit/domain-check`. */
  proofFor(serviceId: string, host: string): string {
    return computeDomainCheckProof(this.hmacKey(), serviceId, host);
  }

  /** Validates and normalizes an owner-supplied hostname against §7 rules. */
  validateHost(rawHost: unknown) {
    return parseServiceDomainHost(rawHost, this.reservedDomains);
  }

  /**
   * Records a custom domain on the app (writes nothing at Cloudflare yet, §6.2) and runs an immediate DNS check.
   */
  async add(
    caller: { accountId: string; sessionId?: string },
    serviceId: string,
    rawHost: unknown,
  ): Promise<ManagedServiceDomain> {
    const service = await this.lifecycle.owned(caller, serviceId);
    const route = await this.db.managedSandboxRoute.findUnique({ where: { serviceId: service.id } });
    if (!route || route.revokedAt) {
      throw new BadRequestException('This app has no URL and cannot have a custom domain.');
    }
    const parsed = this.validateHost(rawHost);
    const now = this.now();

    const existing = await this.db.managedServiceDomain.findUnique({ where: { serviceId: service.id } });
    if (existing && existing.state !== 'REMOVED' && existing.host !== null) {
      if (existing.host === parsed.host) {
        return this.checkDomain(service.id, { manual: true });
      }
      throw new ConflictException(
        `This app already has the domain ${existing.host}. Remove it before adding another.`,
      );
    }

    const retiring = existing
      ? [...existing.retiringCloudflareIds, ...(existing.cloudflareId ? [existing.cloudflareId] : [])]
      : [];

    await this.db.managedServiceDomain.upsert({
      where: { serviceId: service.id },
      create: {
        serviceId: service.id,
        host: parsed.host,
        state: 'WAITING_DNS',
        verified: false,
        via: null,
        pendingVia: null,
        waitingSince: now,
        nextCheckAt: now,
        createdBySessionId: caller.sessionId ?? null,
      },
      update: {
        host: parsed.host,
        state: 'WAITING_DNS',
        verified: false,
        via: null,
        pendingVia: null,
        cloudflareId: null,
        retiringCloudflareIds: retiring,
        found: null as unknown as Prisma.InputJsonValue,
        checkedAt: null,
        waitingSince: now,
        nextCheckAt: now,
        liveAt: null,
        changedAt: null,
        mismatchSince: null,
        notifiedLiveAt: null,
        notifiedChangedAt: null,
        createdBySessionId: caller.sessionId ?? null,
      },
    });

    return this.checkDomain(service.id, { manual: true });
  }

  /**
   * Removes the custom domain from an app. Stops serving immediately, keeps `previous_host` for §4.4,
   * and keeps `cloudflare_id` until Cloudflare confirms deletion (with retries on failure, §6.4).
   */
  async remove(
    serviceId: string,
    opts: { accountId?: string; byAdmin?: boolean; adminId?: string } = {},
  ): Promise<ManagedServiceDomain> {
    const service = opts.accountId
      ? await this.lifecycle.owned({ accountId: opts.accountId }, serviceId)
      : await this.db.managedService.findFirst({
        where: { id: serviceId, deploymentId: this.lifecycle.deploymentId, deletedAt: null, state: { not: 'DELETED' } },
      });
    if (!service) throw new NotFoundException('Hosted service not found.');

    const existing = await this.db.managedServiceDomain.findUnique({ where: { serviceId: service.id } });
    if (!existing || existing.state === 'REMOVED' || existing.host === null) {
      throw new NotFoundException('This app has no custom domain.');
    }

    const removedHost = existing.host;
    const now = this.now();
    const needsCfCleanup = Boolean(existing.cloudflareId || existing.retiringCloudflareIds.length > 0);
    await this.db.managedServiceDomain.update({
      where: { id: existing.id },
      data: {
        previousHost: removedHost,
        host: null,
        state: 'REMOVED',
        verified: false,
        via: null,
        pendingVia: null,
        mismatchSince: null,
        nextCheckAt: needsCfCleanup ? now : null,
        found: null as unknown as Prisma.InputJsonValue,
      },
    });

    await this.cleanupCloudflareIds(existing.id);

    if (opts.byAdmin) {
      logger.log(`administrator ${opts.adminId ?? 'unknown'} removed custom domain ${removedHost} from hosted service ${service.id}`);
      await this.lifecycle.notify(service.accountId, {
        serviceId: service.id,
        kind: 'DOMAIN_REMOVED_BY_ADMIN',
        title: `${removedHost} was removed from ${service.name}`,
        message: `An administrator of this Orbit server removed ${removedHost} from ${service.name}. Delete its DNS record too. The app is still reachable at its Orbit address.`,
      });
    }

    return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: existing.id } });
  }

  /** Resumes checking on a PAUSED (or DNS_CHANGED / WAITING_DNS) domain ("Try again", §4.2). */
  async retry(caller: { accountId: string }, serviceId: string): Promise<ManagedServiceDomain> {
    const service = await this.lifecycle.owned(caller, serviceId);
    const existing = await this.db.managedServiceDomain.findUnique({ where: { serviceId: service.id } });
    if (!existing || existing.state === 'REMOVED' || existing.host === null) {
      throw new NotFoundException('This app has no custom domain.');
    }
    const now = this.now();
    await this.db.managedServiceDomain.update({
      where: { id: existing.id },
      data: {
        ...(existing.verified ? {} : { state: 'WAITING_DNS', waitingSince: now }),
        mismatchSince: null,
        nextCheckAt: now,
      },
    });
    return this.checkDomain(service.id, { manual: true });
  }

  /** Runs an immediate check ("Check now", §4.2). */
  async checkNow(caller: { accountId: string }, serviceId: string): Promise<ManagedServiceDomain> {
    const service = await this.lifecycle.owned(caller, serviceId);
    const existing = await this.db.managedServiceDomain.findUnique({ where: { serviceId: service.id } });
    if (!existing || existing.state === 'REMOVED' || existing.host === null) {
      throw new NotFoundException('This app has no custom domain.');
    }
    return this.checkDomain(service.id, { manual: true });
  }

  /**
   * One request that updates variables naming another address of this app and restarts (or reverts them back, §4.4).
   * A stopped app is NOT started on apply; values take effect at its next start.
   */
  async updateAddressVariables(
    caller: { accountId: string },
    serviceId: string,
    input: { action?: 'apply' | 'revert'; variables?: Array<{ component: string; name: string }>; signupSite?: string | null },
  ): Promise<ManagedService> {
    const action = input.action ?? 'apply';
    const domain = await this.db.managedServiceDomain.findUnique({ where: { serviceId } });
    const route = await this.db.managedSandboxRoute.findUnique({ where: { serviceId } });
    if (!route || route.revokedAt) {
      throw new NotFoundException('Hosted service route not found.');
    }

    if (action === 'revert') {
      const saved = parsePreviousVariables(domain?.previousVariables);
      if (!domain || !saved || saved.entries.length === 0) {
        throw new ConflictException('There are no previous variable values to put back.');
      }
      return this.lifecycle.updateVariablesAndRestart(caller, serviceId, async (row) => {
        const shouldRestart = saved.wasRunning || ['RUNNING', 'DEPLOYING', 'FAILED', 'CRASH_LOOP'].includes(row.state);
        return {
          updates: saved.entries.map((e) => ({ component: e.component, name: e.name, value: e.oldValue })),
          restart: shouldRestart,
          afterWrite: async (tx) => {
            await tx.managedServiceDomain.update({
              where: { id: domain.id },
              data: { previousVariables: null as unknown as Prisma.InputJsonValue },
            });
          },
        };
      });
    }

    const { shownHost, otherHosts } = this.hostsForVariables(route, domain, input.signupSite ?? null);
    return this.lifecycle.updateVariablesAndRestart(caller, serviceId, async (row, components) => {
      const candidates = findServiceAddressVariables(components, shownHost, otherHosts)
        .filter((v): v is ServiceAddressVariable & { suggestedValue: string } => v.suggestedValue !== null);
      const selected = input.variables && input.variables.length > 0
        ? candidates.filter((c) => input.variables!.some((v) => v.component === c.component && v.name === c.name))
        : candidates;
      if (selected.length === 0) {
        throw new BadRequestException('No environment variables need updating.');
      }
      const wasRunning = row.state === 'RUNNING' || (await this.lifecycle.recovering(row));
      const snapshot: StoredPreviousVariables = {
        wasRunning,
        updatedAt: this.now().toISOString(),
        entries: selected.map((v) => ({
          component: v.component,
          name: v.name,
          oldValue: v.currentValue,
          newValue: v.suggestedValue,
        })),
      };
      return {
        updates: selected.map((v) => ({ component: v.component, name: v.name, value: v.suggestedValue })),
        restart: wasRunning,
        afterWrite: async (tx) => {
          if (domain) {
            await tx.managedServiceDomain.update({
              where: { id: domain.id },
              data: { previousVariables: snapshot as unknown as Prisma.InputJsonValue },
            });
          } else {
            await tx.managedServiceDomain.create({
              data: {
                serviceId: row.id,
                host: null,
                state: 'REMOVED',
                verified: false,
                previousVariables: snapshot as unknown as Prisma.InputJsonValue,
              },
            });
          }
        },
      };
    });
  }

  /** Called when a hosted service is deleted: immediately stops serving and attempts Cloudflare cleanup. */
  async cleanupForServiceDeletion(serviceId: string): Promise<void> {
    const row = await this.db.managedServiceDomain.findUnique({ where: { serviceId } });
    if (!row) return;
    const now = this.now();
    if (row.state !== 'REMOVED' || row.host !== null || row.verified) {
      await this.db.managedServiceDomain.update({
        where: { id: row.id },
        data: {
          previousHost: row.host ?? row.previousHost,
          host: null,
          state: 'REMOVED',
          verified: false,
          via: null,
          pendingVia: null,
          mismatchSince: null,
          nextCheckAt: (row.cloudflareId || row.retiringCloudflareIds.length > 0) ? now : null,
        },
      });
    }
    await this.cleanupCloudflareIds(row.id);
  }

  /**
   * Called before deleting an account: stops serving every custom domain of the account and deletes its
   * Cloudflare custom hostnames. Returns how many domain rows still have undeleted Cloudflare IDs.
   */
  async cleanupForAccountDeletion(accountId: string): Promise<number> {
    const rows = await this.db.managedServiceDomain.findMany({
      where: { service: { accountId } },
      select: { id: true, serviceId: true },
    });
    for (const row of rows) {
      await this.cleanupForServiceDeletion(row.serviceId);
    }
    return this.db.managedServiceDomain.count({
      where: {
        service: { accountId },
        OR: [
          { cloudflareId: { not: null } },
          { retiringCloudflareIds: { isEmpty: false } },
        ],
      },
    });
  }

  /**
   * Deletes `cloudflare_id` (when row is REMOVED or unverified PAUSED) and any `retiring_cloudflare_ids` at Cloudflare.
   * Keeps each ID in Postgres until Cloudflare confirms deletion (§6.4), and clears `nextCheckAt` on REMOVED/PAUSED
   * once nothing remains to delete so the sweep does not pick the row up forever.
   */
  async cleanupCloudflareIds(domainId: string): Promise<boolean> {
    const row = await this.db.managedServiceDomain.findUnique({ where: { id: domainId } });
    if (!row) return true;
    const now = this.now();
    const initialCfId = row.cloudflareId;
    const shouldDeleteActive = Boolean(initialCfId && (row.state === 'REMOVED' || (!row.verified && row.state === 'PAUSED')));
    let activeDeleted = false;
    let anyFailed = false;

    if (shouldDeleteActive && initialCfId) {
      try {
        const deleted = await this.cloudflare.delete(initialCfId);
        if (deleted) activeDeleted = true;
        else anyFailed = true;
      } catch (err) {
        anyFailed = true;
        logger.warn(`Cloudflare custom hostname ${initialCfId} delete failed; will retry: ${(err as Error).message}`);
      }
    }

    const deletedRetiring = new Set<string>();
    for (const id of row.retiringCloudflareIds) {
      try {
        const deleted = await this.cloudflare.delete(id);
        if (deleted) deletedRetiring.add(id);
        else anyFailed = true;
      } catch (err) {
        anyFailed = true;
        logger.warn(`Retiring Cloudflare custom hostname ${id} delete failed; will retry: ${(err as Error).message}`);
      }
    }

    const latest = await this.db.managedServiceDomain.findUnique({ where: { id: row.id } });
    if (!latest) return !anyFailed;

    const clearActive = activeDeleted && latest.cloudflareId === initialCfId
      && (latest.state === 'REMOVED' || (!latest.verified && latest.state === 'PAUSED'));
    const nextCloudflareId = clearActive ? null : latest.cloudflareId;
    const nextRetiring = latest.retiringCloudflareIds.filter((id) => !deletedRetiring.has(id));
    const isIdleState = latest.state === 'REMOVED' || (!latest.verified && latest.state === 'PAUSED');
    const hasPendingDeletes = (isIdleState && nextCloudflareId !== null) || nextRetiring.length > 0;
    const nextCheckAt = isIdleState
      ? (hasPendingDeletes ? new Date(now.getTime() + DOMAIN_CF_DELETE_RETRY_MS) : null)
      : latest.nextCheckAt;

    const changed = nextCloudflareId !== latest.cloudflareId
      || nextRetiring.length !== latest.retiringCloudflareIds.length
      || (nextCheckAt?.getTime() ?? null) !== (latest.nextCheckAt?.getTime() ?? null);
    if (changed) {
      await this.db.managedServiceDomain.updateMany({
        where: {
          id: latest.id,
          cloudflareId: latest.cloudflareId,
          state: latest.state,
          verified: latest.verified,
        },
        data: {
          cloudflareId: nextCloudflareId,
          retiringCloudflareIds: nextRetiring,
          ...(isIdleState ? { nextCheckAt } : {}),
        },
      });
    }
    return !anyFailed;
  }

  /**
   * Deletes an orphaned Cloudflare custom hostname created after its row moved or disappeared.
   * If deletion fails, appends the ID to `retiring_cloudflare_ids` on the row so the sweep retries it.
   */
  private async deleteOrRetireOrphanCloudflareId(domainId: string, cloudflareId: string): Promise<void> {
    try {
      const deleted = await this.cloudflare.delete(cloudflareId);
      if (deleted) return;
    } catch (err) {
      logger.warn(`Orphaned Cloudflare custom hostname ${cloudflareId} delete failed; queuing retry: ${(err as Error).message}`);
    }
    const latest = await this.db.managedServiceDomain.findUnique({ where: { id: domainId } });
    if (!latest) return;
    if (latest.cloudflareId === cloudflareId || latest.retiringCloudflareIds.includes(cloudflareId)) return;
    const retryAt = new Date(this.now().getTime() + DOMAIN_CF_DELETE_RETRY_MS);
    await this.db.managedServiceDomain.update({
      where: { id: latest.id },
      data: {
        retiringCloudflareIds: [...latest.retiringCloudflareIds, cloudflareId],
        ...(latest.state === 'REMOVED' || latest.state === 'PAUSED'
          ? { nextCheckAt: latest.nextCheckAt && latest.nextCheckAt < retryAt ? latest.nextCheckAt : retryAt }
          : {}),
      },
    });
  }

  /**
   * Pure database query returning all allowed hostnames for Orbit's entry (`via = entry` or `pending_via = entry`).
   * Never performs any DNS lookup (§6.5).
   */
  async listAllowedEntryHosts(): Promise<string[]> {
    const rows = await this.db.managedServiceDomain.findMany({
      where: {
        verified: true,
        host: { not: null },
        state: { in: ['PROVISIONING_CERT', 'LIVE'] },
        OR: [{ via: 'ENTRY' }, { pendingVia: 'ENTRY' }],
        service: {
          deploymentId: this.lifecycle.deploymentId,
          deletedAt: null,
          state: { not: 'DELETED' },
          account: { NOT: ACCOUNT_OFF },
          routes: { some: { revokedAt: null } },
        },
      },
      select: { host: true },
      orderBy: { host: 'asc' },
    });
    return rows.map((r) => r.host!).filter(Boolean);
  }

  /** Background sweep pass: advances due domain checks and retries pending Cloudflare deletions. */
  async sweep(): Promise<void> {
    const now = this.now();
    const due = await this.db.managedServiceDomain.findMany({
      where: {
        service: { deploymentId: this.lifecycle.deploymentId },
        OR: [
          { nextCheckAt: { lte: now } },
          {
            state: { in: ['REMOVED', 'PAUSED'] },
            OR: [
              { cloudflareId: { not: null } },
              { retiringCloudflareIds: { isEmpty: false } },
            ],
          },
          {
            service: { OR: [{ deletedAt: { not: null } }, { state: 'DELETED' }] },
            OR: [
              { host: { not: null } },
              { cloudflareId: { not: null } },
              { retiringCloudflareIds: { isEmpty: false } },
            ],
          },
        ],
      },
      orderBy: [{ nextCheckAt: 'asc' }, { updatedAt: 'asc' }],
      select: { serviceId: true },
    });

    const active = new Set<Promise<void>>();
    for (const { serviceId } of due) {
      const work = this.checkDomain(serviceId, { manual: false })
        .then(() => undefined)
        .catch((err) => {
          logger.warn(`Domain sweep failed for service ${serviceId}: ${(err as Error).message}`);
        })
        .finally(() => active.delete(work));
      active.add(work);
      if (active.size >= 4) await Promise.race(active);
    }
    await Promise.all(active);
  }

  /** Core per-domain reconciliation step (DNS look, claim/move, Cloudflare hostname, HTTPS probe, state transitions). */
  async checkDomain(serviceId: string, opts: { manual: boolean }): Promise<ManagedServiceDomain> {
    const row = await this.db.managedServiceDomain.findUnique({
      where: { serviceId },
      include: {
        service: {
          include: {
            routes: true,
            account: { select: { closedAt: true, user: { select: { disabledAt: true } } } },
          },
        },
      },
    });
    if (!row) throw new NotFoundException('This app has no custom domain.');

    const service = row.service;
    const route = service.routes[0] ?? null;

    // 1. Deleted/purged service or REMOVED domain: ensure removed and drain Cloudflare IDs.
    if (row.state === 'REMOVED' || row.host === null || service.deletedAt !== null || service.state === 'DELETED' || !route || route.revokedAt) {
      if (row.state !== 'REMOVED' || row.host !== null || row.verified) {
        await this.db.managedServiceDomain.updateMany({
          where: { id: row.id, host: row.host, state: row.state, verified: row.verified },
          data: {
            previousHost: row.host ?? row.previousHost,
            host: null,
            state: 'REMOVED',
            verified: false,
            via: null,
            pendingVia: null,
            mismatchSince: null,
          },
        });
      }
      await this.cleanupCloudflareIds(row.id);
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    // Always retry any retiring Cloudflare IDs even while active.
    if (row.retiringCloudflareIds.length > 0) {
      await this.cleanupCloudflareIds(row.id);
    }

    if (row.state === 'PAUSED' && !opts.manual) {
      if (row.cloudflareId || row.retiringCloudflareIds.length > 0 || row.nextCheckAt !== null) {
        await this.cleanupCloudflareIds(row.id);
      }
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    const now = this.now();
    const host = row.host;

    // 2. Authoritative DNS inspection (§4.2, §4.8).
    const dns = await inspectServiceDomainDns(this.dns, {
      host,
      expectedTarget: route.host,
      expectedTxtToken: serviceDomainTxtToken(service.id),
      entryIp: this.config.entryIp,
      currentlyLiveOnCloudflare: row.state === 'LIVE' && row.via === 'CLOUDFLARE',
      currentVia: domainViaToString(row.via),
    });

    // Transient NS failure is NEVER a DNS change (§4.2). Fence on host/state/verified so stale checks drop cleanly.
    if (dns.transientError) {
      const nextCheckAt = this.nextCheckAfterTransient(row, now);
      await this.db.managedServiceDomain.updateMany({
        where: { id: row.id, host, state: row.state, verified: row.verified },
        data: { checkedAt: now, nextCheckAt },
      });
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    // 3. Branch on whether DNS proof + routing + CAA passed.
    if (dns.ok && dns.via) {
      return this.handleDnsValid(row, service, dns, dns.via, opts.manual, now);
    }
    return this.handleDnsInvalid(row, service, dns, now);
  }

  private nextCheckAfterTransient(row: ManagedServiceDomain, now: Date): Date | null {
    if (row.state === 'LIVE') return new Date(now.getTime() + DOMAIN_LIVE_POLL_MS);
    if (row.state === 'PROVISIONING_CERT') return new Date(now.getTime() + DOMAIN_PROVISIONING_POLL_MS);
    if (row.state === 'DNS_CHANGED') return new Date(now.getTime() + DOMAIN_CHANGED_POLL_MS);
    if (row.state === 'WAITING_DNS') return new Date(now.getTime() + this.waitingPollMs(row.waitingSince, now));
    return null;
  }

  private waitingPollMs(waitingSince: Date | null, now: Date): number {
    if (!waitingSince) return DOMAIN_WAITING_FAST_MS;
    return now.getTime() - waitingSince.getTime() < DOMAIN_WAITING_FAST_WINDOW_MS
      ? DOMAIN_WAITING_FAST_MS
      : DOMAIN_WAITING_SLOW_MS;
  }

  private async handleDnsValid(
    initialRow: ManagedServiceDomain,
    service: ManagedService,
    dns: ServiceDomainDnsInspection,
    detectedVia: 'cloudflare' | 'entry',
    manual: boolean,
    now: Date,
  ): Promise<ManagedServiceDomain> {
    let row = initialRow;
    const host = row.host!;
    const targetVia = stringToDomainVia(detectedVia);

    // Step 3a: Claim (or move from another app!) if this row does not hold verified ownership yet (§6.2).
    if (!row.verified) {
      const moved = await this.claimOrMoveVerifiedHost(
        row.id,
        host,
        row.state,
        row.waitingSince,
        targetVia,
        dns,
        now,
      );
      if (!moved.claimed) {
        // The row changed (removed, replaced with another host, or claimed concurrently) while DNS ran -> drop!
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
      row = moved.claimed;
      if (moved.previousHolderToNotify) {
        await this.notifyDnsChanged(
          moved.previousHolderToNotify.accountId,
          moved.previousHolderToNotify.serviceId,
          moved.previousHolderToNotify.serviceName,
          host,
          `${host} now points to another app.`,
        );
      }
      if (moved.previousHolderNeedsCfCleanup) {
        await this.cleanupCloudflareIds(moved.previousHolderNeedsCfCleanup);
      }
    } else if (row.via !== targetVia) {
      // Bare domain moving between Cloudflare and Entry (§4.8, §6.4):
      // `via` stays on the old path and `pendingVia` holds the new path until §4.2 HTTPS probe passes!
      if (row.pendingVia !== targetVia) {
        const { count } = await this.db.managedServiceDomain.updateMany({
          where: { id: row.id, host, verified: true, state: row.state, via: row.via },
          data: { pendingVia: targetVia, checkedAt: now },
        });
        if (count !== 1) return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
        row = await this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
    } else if (row.state === 'DNS_CHANGED') {
      // DNS returned within 7 days! Re-enter PROVISIONING_CERT and reset waitingSince so a fresh 7 days starts (§4.2).
      const { count } = await this.db.managedServiceDomain.updateMany({
        where: { id: row.id, host, verified: true, state: 'DNS_CHANGED' },
        data: {
          state: 'PROVISIONING_CERT',
          waitingSince: now,
          changedAt: null,
          mismatchSince: null,
          notifiedChangedAt: null,
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + DOMAIN_PROVISIONING_POLL_MS),
          found: foundFromDns(dns) as unknown as Prisma.InputJsonValue,
        },
      });
      if (count !== 1) return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      row = await this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    // Step 3b: Ensure Cloudflare custom hostname exists when targeting Cloudflare (ONLY after DNS proof, §6.2!).
    let cloudflareErrors: string[] = [];
    if (targetVia === 'CLOUDFLARE') {
      const cf = await this.ensureCloudflareHostname(row, host, manual);
      if (!cf.stillValid) {
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
      row = cf.row;
      cloudflareErrors = cf.errors;
    }

    // Step 3c: Prove Live over HTTPS through the hostname itself (§4.2).
    const expectedProof = this.proofFor(service.id, host);
    const probe = await this.prober.probe(host, expectedProof);
    const probeMatchedPath = probe.ok && probe.via === detectedVia;

    const fence = {
      id: row.id,
      host,
      verified: true,
      state: row.state,
      via: row.via,
      pendingVia: row.pendingVia,
    };

    if (probeMatchedPath) {
      // Finalize migration if `pendingVia` was active!
      const migratingOffCloudflare = row.via === 'CLOUDFLARE' && targetVia === 'ENTRY';
      const oldCfId = migratingOffCloudflare ? row.cloudflareId : null;
      const retiring = oldCfId
        ? [...new Set([...row.retiringCloudflareIds, oldCfId])]
        : row.retiringCloudflareIds;

      const shouldNotifyLive = row.notifiedLiveAt === null;
      const { count } = await this.db.managedServiceDomain.updateMany({
        where: { ...fence, notifiedLiveAt: row.notifiedLiveAt },
        data: {
          via: targetVia,
          pendingVia: null,
          state: 'LIVE',
          verified: true,
          liveAt: row.liveAt ?? now,
          changedAt: null,
          mismatchSince: null,
          notifiedChangedAt: null,
          notifiedLiveAt: row.notifiedLiveAt ?? now,
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + DOMAIN_LIVE_POLL_MS),
          found: foundFromDns(dns, { cause: null, message: null, probeError: null }) as unknown as Prisma.InputJsonValue,
          ...(migratingOffCloudflare ? { cloudflareId: null, retiringCloudflareIds: retiring } : {}),
        },
      });
      if (count !== 1) return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      const updated = await this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });

      if (migratingOffCloudflare && oldCfId) {
        await this.cleanupCloudflareIds(updated.id);
      }
      if (shouldNotifyLive) {
        await this.lifecycle.notify(service.accountId, {
          serviceId: service.id,
          kind: 'DOMAIN_LIVE',
          title: `${host} is live`,
          message: `${service.name} is now reachable at https://${host}. Its Orbit address still works as a fallback.`,
        });
        await this.maybeNotifyAdminsCapacity();
      }
      return updated;
    }

    // Probe did not yet confirm this app on the target path.
    const probeError = probe.ok
      ? `https://${host} answered via ${probe.via}, waiting for ${detectedVia}.`
      : probe.reason;
    // §4.2: Only an answer from something else (WRONG_TARGET) may leave LIVE; no answer / outage keeps LIVE!
    const isWrongTarget = !probe.ok && probe.kind === 'WRONG_TARGET';

    if (row.state === 'LIVE' && row.pendingVia === null) {
      if (!isWrongTarget) {
        await this.db.managedServiceDomain.updateMany({
          where: fence,
          data: {
            mismatchSince: null,
            checkedAt: now,
            nextCheckAt: new Date(now.getTime() + DOMAIN_PROBE_OUTAGE_RETRY_MS),
            found: foundFromDns(dns, {
              cause: null,
              message: null,
              probeError,
              cloudflareErrors,
            }) as unknown as Prisma.InputJsonValue,
          },
        });
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }

      // Definite WRONG_TARGET answer on a LIVE domain: 1-minute confirmation before DNS_CHANGED (§4.2).
      if (row.mismatchSince === null) {
        await this.db.managedServiceDomain.updateMany({
          where: { ...fence, mismatchSince: null },
          data: {
            mismatchSince: now,
            checkedAt: now,
            nextCheckAt: new Date(now.getTime() + DOMAIN_MISMATCH_CONFIRM_MS),
          },
        });
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
      const { count } = await this.db.managedServiceDomain.updateMany({
        where: { ...fence, mismatchSince: row.mismatchSince },
        data: {
          state: 'DNS_CHANGED',
          changedAt: now,
          mismatchSince: null,
          notifiedChangedAt: now,
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + DOMAIN_CHANGED_POLL_MS),
          found: foundFromDns(dns, {
            cause: 'PROBE_FAILED',
            message: probeError,
            probeError,
            cloudflareErrors,
          }) as unknown as Prisma.InputJsonValue,
        },
      });
      if (count === 1) {
        await this.notifyDnsChanged(service.accountId, service.id, service.name, host, probeError);
      }
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    // Still provisioning certificate (or waiting for migration path to serve).
    const foundCause = cloudflareErrors.length > 0 ? 'CLOUDFLARE_ERROR' : 'PROBE_FAILED';
    const foundMessage = cloudflareErrors.length > 0
      ? cloudflareErrors.join(' ')
      : probeError;
    await this.db.managedServiceDomain.updateMany({
      where: fence,
      data: {
        checkedAt: now,
        nextCheckAt: new Date(now.getTime() + DOMAIN_PROVISIONING_POLL_MS),
        found: foundFromDns(dns, {
          cause: foundCause,
          message: foundMessage,
          cloudflareErrors,
          probeError,
        }) as unknown as Prisma.InputJsonValue,
      },
    });
    return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
  }

  private async handleDnsInvalid(
    row: ManagedServiceDomain,
    service: ManagedService,
    dns: ServiceDomainDnsInspection,
    now: Date,
  ): Promise<ManagedServiceDomain> {
    const host = row.host!;
    const found = foundFromDns(dns) as unknown as Prisma.InputJsonValue;
    const fence = {
      id: row.id,
      host,
      state: row.state,
      verified: row.verified,
    };

    if (row.state === 'WAITING_DNS' || row.state === 'PAUSED') {
      const waitingSince = row.waitingSince ?? row.createdAt;
      if (now.getTime() - waitingSince.getTime() >= DOMAIN_SEVEN_DAYS_MS) {
        await this.db.managedServiceDomain.updateMany({
          where: { ...fence, waitingSince: row.waitingSince },
          data: {
            state: 'PAUSED',
            verified: false,
            checkedAt: now,
            nextCheckAt: null,
            found,
          },
        });
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
      await this.db.managedServiceDomain.updateMany({
        where: { ...fence, waitingSince: row.waitingSince },
        data: {
          state: 'WAITING_DNS',
          waitingSince,
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + this.waitingPollMs(waitingSince, now)),
          found,
        },
      });
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    if (row.state === 'PROVISIONING_CERT') {
      const waitingSince = row.waitingSince ?? row.createdAt;
      if (now.getTime() - waitingSince.getTime() >= DOMAIN_SEVEN_DAYS_MS) {
        return this.expireVerifiedDomain(row, dns, now);
      }
      await this.db.managedServiceDomain.updateMany({
        where: { ...fence, waitingSince: row.waitingSince },
        data: {
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + DOMAIN_PROVISIONING_POLL_MS),
          found,
        },
      });
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    if (row.state === 'LIVE') {
      // §4.2: "After the first such answer Orbit looks again within a minute before it says so."
      if (row.mismatchSince === null) {
        await this.db.managedServiceDomain.updateMany({
          where: { ...fence, mismatchSince: null },
          data: {
            mismatchSince: now,
            checkedAt: now,
            nextCheckAt: new Date(now.getTime() + DOMAIN_MISMATCH_CONFIRM_MS),
          },
        });
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
      const { count } = await this.db.managedServiceDomain.updateMany({
        where: { ...fence, mismatchSince: row.mismatchSince },
        data: {
          state: 'DNS_CHANGED',
          changedAt: now,
          mismatchSince: null,
          pendingVia: null,
          notifiedChangedAt: row.notifiedChangedAt ?? now,
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + DOMAIN_CHANGED_POLL_MS),
          found,
        },
      });
      if (count === 1 && !row.notifiedChangedAt) {
        await this.notifyDnsChanged(
          service.accountId,
          service.id,
          service.name,
          host,
          dns.message ?? `${host} no longer points to this app.`,
        );
      }
      return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
    }

    // DNS_CHANGED: check if 7-day grace period has elapsed (§4.2, §6.2).
    const changedAt = row.changedAt ?? now;
    if (now.getTime() - changedAt.getTime() >= DOMAIN_SEVEN_DAYS_MS) {
      return this.expireVerifiedDomain(row, dns, now);
    }
    await this.db.managedServiceDomain.updateMany({
      where: { ...fence, changedAt: row.changedAt },
      data: {
        checkedAt: now,
        nextCheckAt: new Date(now.getTime() + DOMAIN_CHANGED_POLL_MS),
        found,
      },
    });
    return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
  }

  /**
   * Acquires the per-host advisory lock and claims verified ownership of `host`.
   * Re-checks inside the lock that the row still holds `host`, `expectedState`, `verified = false`, and
   * `expectedWaitingSince` so a stale check after remove+add is dropped cleanly.
   * If another row currently holds `host`, atomically moves `host` and its `cloudflare_id` (when compatible)
   * to the claiming row in one transaction (§6.2).
   */
  private async claimOrMoveVerifiedHost(
    domainId: string,
    host: string,
    expectedState: ManagedServiceDomainState,
    expectedWaitingSince: Date | null,
    targetVia: ManagedServiceDomainVia,
    dns: ServiceDomainDnsInspection,
    now: Date,
  ): Promise<{
    claimed: ManagedServiceDomain | null;
    previousHolderToNotify: { accountId: string; serviceId: string; serviceName: string } | null;
    previousHolderNeedsCfCleanup: string | null;
  }> {
    return withTransactionRetry(this.db, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`service_domain:${host}`}))`;

      const current = await tx.managedServiceDomain.findUnique({ where: { id: domainId } });
      if (
        !current
        || current.host !== host
        || current.verified
        || current.state !== expectedState
        || (current.waitingSince?.getTime() ?? null) !== (expectedWaitingSince?.getTime() ?? null)
      ) {
        return { claimed: null, previousHolderToNotify: null, previousHolderNeedsCfCleanup: null };
      }

      const holder = await tx.managedServiceDomain.findFirst({
        where: { host, verified: true, id: { not: domainId } },
        include: { service: { select: { id: true, name: true, accountId: true } } },
      });

      let transferredCfId: string | null = null;
      let previousHolderToNotify: { accountId: string; serviceId: string; serviceName: string } | null = null;
      let previousHolderNeedsCfCleanup: string | null = null;

      if (holder) {
        const reuseCf = Boolean(holder.cloudflareId && targetVia === 'CLOUDFLARE');
        transferredCfId = reuseCf ? holder.cloudflareId : null;
        const retireOnHolder = holder.cloudflareId && !reuseCf
          ? [...new Set([...holder.retiringCloudflareIds, holder.cloudflareId])]
          : holder.retiringCloudflareIds;
        if (holder.cloudflareId && !reuseCf) previousHolderNeedsCfCleanup = holder.id;

        const movedFound: ServiceDomainFoundView = {
          cause: 'DNS_MOVED_APP',
          message: `${host} now points to another app.`,
          nameservers: dns.nameservers,
          dnsProvider: dns.dnsProvider?.id ?? null,
          dnsProviderName: dns.dnsProvider?.name ?? null,
        };
        await tx.managedServiceDomain.update({
          where: { id: holder.id },
          data: {
            verified: false,
            state: 'DNS_CHANGED',
            pendingVia: null,
            cloudflareId: null,
            retiringCloudflareIds: retireOnHolder,
            changedAt: holder.changedAt ?? now,
            mismatchSince: null,
            notifiedChangedAt: holder.notifiedChangedAt ?? now,
            nextCheckAt: new Date(now.getTime() + DOMAIN_CHANGED_POLL_MS),
            found: movedFound as unknown as Prisma.InputJsonValue,
          },
        });
        if (!holder.notifiedChangedAt) {
          previousHolderToNotify = {
            accountId: holder.service.accountId,
            serviceId: holder.service.id,
            serviceName: holder.service.name,
          };
        }
      }

      const claimed = await tx.managedServiceDomain.update({
        where: { id: domainId },
        data: {
          verified: true,
          via: targetVia,
          pendingVia: null,
          state: 'PROVISIONING_CERT',
          waitingSince: now,
          ...(transferredCfId ? { cloudflareId: transferredCfId } : {}),
          changedAt: null,
          mismatchSince: null,
          checkedAt: now,
          nextCheckAt: new Date(now.getTime() + DOMAIN_PROVISIONING_POLL_MS),
          found: foundFromDns(dns) as unknown as Prisma.InputJsonValue,
        },
      });
      return { claimed, previousHolderToNotify, previousHolderNeedsCfCleanup };
    }, loggedRetry(logger, 'serviceDomains.claimOrMove'));
  }

  /**
   * 7-day cleanup (§6.2): takes the per-host lock and checks whether a waiting app now proves DNS for `host`
   * before deleting the Cloudflare custom hostname.
   */
  private async expireVerifiedDomain(
    row: ManagedServiceDomain,
    dns: ServiceDomainDnsInspection,
    now: Date,
  ): Promise<ManagedServiceDomain> {
    const host = row.host!;
    // Look for waiting apps for the same host before deleting at Cloudflare.
    const waiters = await this.db.managedServiceDomain.findMany({
      where: { host, verified: false, state: 'WAITING_DNS', id: { not: row.id } },
      include: { service: { include: { routes: true } } },
      orderBy: { createdAt: 'asc' },
    });

    for (const waiter of waiters) {
      const wRoute = waiter.service.routes[0];
      if (!wRoute || wRoute.revokedAt || waiter.service.deletedAt || waiter.service.state === 'DELETED') continue;
      const wDns = await inspectServiceDomainDns(this.dns, {
        host,
        expectedTarget: wRoute.host,
        expectedTxtToken: serviceDomainTxtToken(waiter.service.id),
        entryIp: this.config.entryIp,
        currentlyLiveOnCloudflare: false,
        currentVia: null,
      });
      if (wDns.ok && wDns.via) {
        // Confirm the expiring row still holds `host` before transferring.
        const stillSame = await this.db.managedServiceDomain.findFirst({
          where: { id: row.id, host, verified: true, state: row.state },
          select: { id: true },
        });
        if (!stillSame) return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
        const result = await this.claimOrMoveVerifiedHost(
          waiter.id,
          host,
          waiter.state,
          waiter.waitingSince,
          stringToDomainVia(wDns.via),
          wDns,
          now,
        );
        if (!result.claimed) continue;
        // Mark the expired holder PAUSED now that the name moved.
        await this.db.managedServiceDomain.updateMany({
          where: { id: row.id, host, verified: false, state: 'DNS_CHANGED' },
          data: { state: 'PAUSED', verified: false, nextCheckAt: null },
        });
        if (result.previousHolderNeedsCfCleanup) {
          await this.cleanupCloudflareIds(result.previousHolderNeedsCfCleanup);
        }
        return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
      }
    }

    // No waiting app matched: pause this row (fenced!) and delete its Cloudflare custom hostname.
    const found = foundFromDns(dns) as unknown as Prisma.InputJsonValue;
    const paused = await withTransactionRetry(this.db, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`service_domain:${host}`}))`;
      const current = await tx.managedServiceDomain.findUnique({ where: { id: row.id } });
      if (
        !current
        || current.host !== host
        || !current.verified
        || current.state !== row.state
        || (current.changedAt?.getTime() ?? null) !== (row.changedAt?.getTime() ?? null)
        || (current.waitingSince?.getTime() ?? null) !== (row.waitingSince?.getTime() ?? null)
      ) {
        return false;
      }
      const needsCleanup = Boolean(current.cloudflareId || current.retiringCloudflareIds.length > 0);
      await tx.managedServiceDomain.update({
        where: { id: row.id },
        data: {
          state: 'PAUSED',
          verified: false,
          pendingVia: null,
          checkedAt: now,
          nextCheckAt: needsCleanup ? new Date(now.getTime() + DOMAIN_CF_DELETE_RETRY_MS) : null,
          found,
        },
      });
      return true;
    }, loggedRetry(logger, 'serviceDomains.expire'));

    if (paused) {
      await this.cleanupCloudflareIds(row.id);
    }
    return this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
  }

  private async ensureCloudflareHostname(
    row: ManagedServiceDomain,
    host: string,
    manual: boolean,
  ): Promise<{ row: ManagedServiceDomain; errors: string[]; stillValid: boolean }> {
    let cfId = row.cloudflareId;
    if (!cfId) {
      // Confirm the row still holds `host` and `verified = true` before creating at Cloudflare.
      const before = await this.db.managedServiceDomain.findUnique({ where: { id: row.id } });
      if (!before || before.host !== host || !before.verified) {
        return { row: before ?? row, errors: [], stillValid: false };
      }
      if (before.cloudflareId) {
        row = before;
        cfId = before.cloudflareId;
      } else {
        try {
          const created = await this.cloudflare.create(host);
          const { count } = await this.db.managedServiceDomain.updateMany({
            where: { id: row.id, host, verified: true, cloudflareId: null },
            data: { cloudflareId: created.id },
          });
          if (count !== 1) {
            // Row was removed, replaced, or won by a concurrent check while Cloudflare answered: delete the orphan!
            const after = await this.db.managedServiceDomain.findUnique({ where: { id: row.id } });
            if (!after || after.cloudflareId !== created.id) {
              await this.deleteOrRetireOrphanCloudflareId(row.id, created.id);
            }
            return { row: after ?? row, errors: [], stillValid: false };
          }
          const updated = await this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
          return { row: updated, errors: [...created.verificationErrors, ...created.sslValidationErrors], stillValid: true };
        } catch (err) {
          // Recover if Cloudflare already has the hostname (e.g., crash right after create).
          const existing = await this.cloudflare.findByHostname(host).catch(() => null);
          if (existing?.id) {
            const { count } = await this.db.managedServiceDomain.updateMany({
              where: { id: row.id, host, verified: true, cloudflareId: null },
              data: { cloudflareId: existing.id },
            });
            if (count !== 1) {
              const after = await this.db.managedServiceDomain.findUnique({ where: { id: row.id } });
              return { row: after ?? row, errors: [], stillValid: Boolean(after && after.host === host && after.verified) };
            }
            const updated = await this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
            return { row: updated, errors: [...existing.verificationErrors, ...existing.sslValidationErrors], stillValid: true };
          }
          return { row, errors: [(err as Error).message], stillValid: true };
        }
      }
    }

    if (row.state === 'PROVISIONING_CERT' || row.pendingVia === 'CLOUDFLARE') {
      try {
        const status = manual
          ? await this.cloudflare.refresh(cfId)
          : await this.cloudflare.get(cfId);
        if (!status) {
          // Hostname vanished at Cloudflare; re-create it only if row still matches.
          const before = await this.db.managedServiceDomain.findUnique({ where: { id: row.id } });
          if (!before || before.host !== host || !before.verified || before.cloudflareId !== cfId) {
            return { row: before ?? row, errors: [], stillValid: false };
          }
          const recreated = await this.cloudflare.create(host);
          const { count } = await this.db.managedServiceDomain.updateMany({
            where: { id: row.id, host, verified: true, cloudflareId: cfId },
            data: { cloudflareId: recreated.id },
          });
          if (count !== 1) {
            await this.deleteOrRetireOrphanCloudflareId(row.id, recreated.id);
            const after = await this.db.managedServiceDomain.findUnique({ where: { id: row.id } });
            return { row: after ?? row, errors: [], stillValid: false };
          }
          const updated = await this.db.managedServiceDomain.findUniqueOrThrow({ where: { id: row.id } });
          return { row: updated, errors: [...recreated.verificationErrors, ...recreated.sslValidationErrors], stillValid: true };
        }
        return { row, errors: [...status.verificationErrors, ...status.sslValidationErrors], stillValid: true };
      } catch (err) {
        return { row, errors: [(err as Error).message], stillValid: true };
      }
    }

    return { row, errors: [], stillValid: true };
  }

  private async notifyDnsChanged(
    accountId: string,
    serviceId: string,
    serviceName: string,
    host: string,
    detail: string,
  ): Promise<void> {
    await this.lifecycle.notify(accountId, {
      serviceId,
      kind: 'DOMAIN_DNS_CHANGED',
      title: `${host} stopped pointing to ${serviceName}`,
      message: `${detail} Orbit is showing the Orbit address again. If any environment variable still holds ${host}, sign-in may fail at the Orbit address until you update it.`,
    });
  }

  private async maybeNotifyAdminsCapacity(): Promise<void> {
    if (!this.options.notifyAdmins) return;
    const count = await this.db.managedServiceDomain.count({
      where: {
        verified: true,
        host: { not: null },
        service: { deploymentId: this.lifecycle.deploymentId, deletedAt: null },
      },
    });
    if (count < DOMAIN_ADMIN_WARNING_THRESHOLD) return;
    const already = await this.db.activity.findFirst({
      where: { type: 'service.domain_capacity_warning' },
      select: { id: true },
    });
    if (already) return;
    await this.db.activity.create({
      data: {
        type: 'service.domain_capacity_warning',
        payload: { count, threshold: DOMAIN_ADMIN_WARNING_THRESHOLD } as Prisma.InputJsonValue,
      },
    });
    await this.options.notifyAdmins(
      `Custom app domains reached ${count}`,
      `This Orbit server now has ${count} active custom app domains. Cloudflare for SaaS includes 100 free custom hostnames; additional hostnames cost $0.10/month each.`,
    ).catch((err) => logger.warn(`Failed to notify admins about domain capacity: ${(err as Error).message}`));
  }

  /** Computes the shown host and all other known hosts for §4.4 variable scanning. */
  hostsForVariables(
    route: Pick<ManagedSandboxRoute, 'host'>,
    domain: ManagedServiceDomain | null,
    signupSite: string | null,
  ): { shownHost: string; otherHosts: string[] } {
    const orbitShown = accountPreviewHost(route.host, signupSite);
    const orbitCn = accountPreviewHost(route.host, 'orbitd.work');
    const isLive = Boolean(domain && domain.verified && domain.state === 'LIVE' && domain.host);
    const shownHost = isLive ? domain!.host! : orbitShown;
    const all = [
      route.host,
      orbitShown,
      orbitCn,
      ...(domain?.host ? [domain.host] : []),
      ...(domain?.previousHost ? [domain.previousHost] : []),
    ];
    return {
      shownHost,
      otherHosts: [...new Set(all.map((h) => h.toLowerCase()).filter((h) => h !== shownHost.toLowerCase()))],
    };
  }

  /** Builds the `domain` object included in `ServiceView` (null when no row and no stale variables). */
  buildView(
    service: Pick<ManagedService, 'id'>,
    route: ManagedSandboxRoute | null,
    domain: ManagedServiceDomain | null,
    components: readonly Pick<ServiceComponent, 'name' | 'preset' | 'environment'>[],
    isPublic: boolean,
    signupSite: string | null,
  ): ServiceDomainView | null {
    if (!domain) return null;
    const found = parseFoundJson(domain.found);
    const savedVars = parsePreviousVariables(domain.previousVariables);
    const { shownHost, otherHosts } = route
      ? this.hostsForVariables(route, domain, signupSite)
      : { shownHost: '', otherHosts: [] };
    const addressVariables = route
      ? findServiceAddressVariables(components, shownHost, otherHosts)
      : [];

    // If the domain was removed and no variables still reference its old address and nothing is revertible, show null.
    if (domain.state === 'REMOVED' && addressVariables.length === 0 && !savedVars) {
      return null;
    }

    const parsed = domain.host ? splitDomainHost(domain.host) : null;
    const records: ServiceDomainRecordView[] = [];
    if (parsed && route) {
      const routingOk = domain.state === 'LIVE' || Boolean(found?.routingVerified);
      const txtOk = domain.state === 'LIVE' || Boolean(found?.txtVerified);
      if (!parsed.isBare) {
        records.push({
          type: 'CNAME',
          name: parsed.prefix,
          fullName: parsed.host,
          value: route.host,
          verified: routingOk,
        });
      } else {
        // The name servers decide which steps/records are shown (§4.8); without entry IP, only Cloudflare works.
        const useCloudflare = !this.config.entryIp
          || found?.dnsProvider === 'cloudflare'
          || (found?.dnsProvider == null && domain.via === 'CLOUDFLARE');
        if (useCloudflare) {
          records.push({
            type: 'CNAME',
            name: '@',
            fullName: parsed.host,
            value: route.host,
            verified: routingOk,
          });
        } else {
          records.push({
            type: 'A',
            name: '@',
            fullName: parsed.host,
            value: this.config.entryIp!,
            verified: routingOk,
          });
        }
        records.push({
          type: 'TXT',
          name: '_orbit',
          fullName: `_orbit.${parsed.host}`,
          value: `orbit-app=${serviceDomainTxtToken(service.id)}`,
          verified: txtOk,
        });
      }
    }

    const displayState: ServiceDomainView['displayState'] =
      domain.state === 'LIVE' && !isPublic ? 'READY' : domain.state;

    return {
      host: domain.host,
      apex: parsed?.apex ?? null,
      isBare: parsed?.isBare ?? false,
      via: domainViaToString(domain.via),
      state: domain.state,
      displayState,
      records,
      found,
      checkedAt: domain.checkedAt?.toISOString() ?? null,
      nextCheckAt: domain.nextCheckAt?.toISOString() ?? null,
      liveAt: domain.liveAt?.toISOString() ?? null,
      changedAt: domain.changedAt?.toISOString() ?? null,
      previousHost: domain.previousHost,
      addressVariables,
      canRevertVariables: Boolean(savedVars && savedVars.entries.length > 0),
      ...(signupSite === 'orbitd.work' ? { slowInMainlandChina: true as const } : {}),
    };
  }
}
