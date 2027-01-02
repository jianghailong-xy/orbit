/**
 * Custom app domains end-to-end against a real migrated PostgreSQL (docs/app-domains-design.md rev 8):
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/service-domains.pg.spec.ts
 *
 * Covers every contract item in the acceptance criteria:
 *   (1) migration 2544 schema, partial unique index on verified host, and idempotency;
 *   (2) two apps waiting for one name and the name moving between them (reusing cloudflare_id atomically);
 *   (3) a failed name server changing nothing, 1-minute mismatch confirmation, poll intervals, 7-day pause & retry;
 *   (4) a private app (running or stopped) giving the same neutral page on its domain, no sign-in/cookie/grant/redeem,
 *       wrong X-Orbit-Preview-Via refused, Orbit address noindex while Live, abuse report keeping reported host,
 *       and admin public-access revoke covering the domain;
 *   (5) bare domain via entry, GET /api/app-domains/entry/allowed refusing wrong secret and holding only allowed names
 *       without touching DNS, and path migration (entry <-> cloudflare) accepting both paths until probed;
 *   (6) cloudflare_id kept until Cloudflare deletion succeeds on remove, app delete, and account delete;
 *   (7) §4.4 variables set, restarted and put back, stopped app not started, and removed host remembered;
 *   (8) feature hidden without settings, admin see & remove, tenant isolation, and runner approval cards.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type IncomingHttpHeaders, request as httpRequest } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { WorkspaceAliasInterceptor } from '../common/workspace-alias.interceptor';
import { PREVIEW_COOKIE, signPreviewCookie } from '../preview/preview-auth';
import { PREVIEW_PREFIX_EXCLUSIONS, PreviewController } from '../preview/preview.controller';
import { PreviewRateLimiter } from '../preview/preview-rate-limiter';
import { PreviewService } from '../preview/preview.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { purgeAccountServices } from './service-account-deletion';
import { ServiceAdminController } from './service-admin.controller';
import { ServiceAdminSettingsService } from './service-admin-setting';
import {
  SERVICE_APPROVAL_REQUIRED,
  SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME,
  SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME,
  serviceCardInput,
} from './service-approval';
import { ServiceControl, ServicesAvailableGuard } from './service-control';
import { OwnerServiceController } from './service.controller';
import type { CloudflareCustomHostname, CloudflareCustomHostnamesClient } from './service-domain-cloudflare';
import type { CaaRecord, DnsRecordQueryResult, ServiceDomainDnsResolver } from './service-domain-dns';
import {
  ENTRY_SECRET_INVALID,
  ServiceDomainEntryController,
  ServiceDomainEntryGuard,
} from './service-domain-entry.controller';
import { serviceDomainTxtToken } from './service-domain-host';
import type { ServiceDomainProber, ServiceDomainProbeResult } from './service-domain-probe';
import {
  DOMAIN_MISMATCH_CONFIRM_MS,
  DOMAIN_PROBE_OUTAGE_RETRY_MS,
  DOMAIN_SEVEN_DAYS_MS,
  DOMAIN_WAITING_FAST_MS,
  DOMAIN_WAITING_FAST_WINDOW_MS,
  DOMAIN_WAITING_SLOW_MS,
  SERVICE_DOMAINS,
  SERVICE_DOMAINS_OFF,
  ServiceDomains,
} from './service-domains';
import { ServiceLifecycle, type ServiceNotice } from './service-lifecycle';
import { SERVICE_LIFECYCLE } from './service-sweep';

const PG_URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const ENTRY_IP = '217.216.108.220';
const ENTRY_SECRET = `entry-secret-${RUN}`;
const MIGRATION = readFileSync(
  path.resolve(__dirname, '../../prisma/migrations/2544_managed_service_domain/migration.sql'),
  'utf8',
);
const pub = uuidToBase62;

type Json = Record<string, any>;
type Answer = { status: number; headers: IncomingHttpHeaders; text: string; json: Json };

function send(
  base: string,
  method: string,
  pathName: string,
  options: { bearer?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Answer> {
  const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body));
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  if (payload) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${pathName}`, { method, agent: false, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: Json = {};
        try { json = JSON.parse(text) as Json; } catch { /* non-json */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function errCode(error: unknown): string | undefined {
  const response = (error as { getResponse?: () => unknown })?.getResponse?.();
  if (response && typeof response === 'object' && 'code' in response) {
    return String((response as { code?: unknown }).code);
  }
  return undefined;
}

class FakeDns implements ServiceDomainDnsResolver {
  queryCount = 0;
  zones = new Map<string, {
    ns: DnsRecordQueryResult<string>;
    cname?: Record<string, DnsRecordQueryResult<string>>;
    a?: Record<string, DnsRecordQueryResult<string>>;
    aaaa?: Record<string, DnsRecordQueryResult<string>>;
    txt?: Record<string, DnsRecordQueryResult<string>>;
    caa?: Record<string, DnsRecordQueryResult<CaaRecord>>;
  }>();

  async resolveZoneNs(apex: string): Promise<DnsRecordQueryResult<string>> {
    this.queryCount += 1;
    return this.zones.get(apex.toLowerCase())?.ns ?? { status: 'OK', values: ['ns1.example-dns.net'] };
  }

  async queryAuthoritative(apex: string) {
    this.queryCount += 1;
    const z = this.zones.get(apex.toLowerCase());
    const nf = { status: 'NOT_FOUND' as const };
    return {
      cname: async (h: string) => z?.cname?.[h.toLowerCase()] ?? nf,
      a: async (h: string) => z?.a?.[h.toLowerCase()] ?? nf,
      aaaa: async (h: string) => z?.aaaa?.[h.toLowerCase()] ?? nf,
      txt: async (h: string) => z?.txt?.[h.toLowerCase()] ?? nf,
      caa: async (h: string) => z?.caa?.[h.toLowerCase()] ?? nf,
    };
  }
}

class FakeCloudflare implements CloudflareCustomHostnamesClient {
  created: string[] = [];
  deleted: string[] = [];
  refreshed: string[] = [];
  failDelete = false;
  private seq = 0;
  private hostnames = new Map<string, CloudflareCustomHostname>();

  async create(hostname: string): Promise<CloudflareCustomHostname> {
    this.seq += 1;
    const rec: CloudflareCustomHostname = {
      id: `cf-${this.seq}`,
      hostname: hostname.toLowerCase(),
      status: 'active',
      sslStatus: 'active',
      verificationErrors: [],
      sslValidationErrors: [],
    };
    this.hostnames.set(rec.id, rec);
    this.created.push(hostname.toLowerCase());
    return rec;
  }

  async get(id: string): Promise<CloudflareCustomHostname | null> {
    return this.hostnames.get(id) ?? null;
  }

  async refresh(id: string): Promise<CloudflareCustomHostname | null> {
    this.refreshed.push(id);
    return this.hostnames.get(id) ?? null;
  }

  async delete(id: string): Promise<boolean> {
    if (this.failDelete) throw new Error('simulated Cloudflare 503');
    this.deleted.push(id);
    this.hostnames.delete(id);
    return true;
  }

  async findByHostname(hostname: string): Promise<CloudflareCustomHostname | null> {
    for (const rec of this.hostnames.values()) {
      if (rec.hostname === hostname.toLowerCase()) return rec;
    }
    return null;
  }
}

test('app domains: migration, DNS/Cloudflare/entry lifecycle, preview security boundary, variables, and admin', {
  skip: !PG_URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  let app: INestApplication | undefined;
  t.after(async () => {
    await app?.close().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const world = await sandboxWorld(db, { previews: true });
  const advance = (ms: number) => { world.clock.now = new Date(world.clock.now.getTime() + ms); };
  await db.sandboxDeploymentSetting.upsert({
    where: { id: 1 },
    create: { id: 1, publicPreviews: true },
    update: { publicPreviews: true },
  });

  const notices: Array<{ accountId: string; notice: ServiceNotice }> = [];
  const lifecycle = new ServiceLifecycle(
    db,
    world.lifecycle.kube,
    world.lifecycle.kube,
    world.profile.sandbox!,
    world.profile.environmentId,
    { resolve: async () => POSTGRES },
    {
      enabled: true,
      now: () => world.clock.now,
      notify: async (accountId, notice) => { notices.push({ accountId, notice }); },
    },
  );

  const fakeDns = new FakeDns();
  const fakeCf = new FakeCloudflare();
  let probeHandler: (host: string, expectedProof: string) => Promise<ServiceDomainProbeResult> =
    async () => ({ ok: true, via: 'cloudflare' });
  const fakeProber: ServiceDomainProber = {
    probe: (host, expectedProof) => probeHandler(host, expectedProof),
  };

  const domains = new ServiceDomains(
    lifecycle,
    {
      cloudflareZoneId: 'zone-test',
      cloudflareApiToken: 'token-test',
      entryIp: ENTRY_IP,
      entrySecret: ENTRY_SECRET,
    },
    fakeDns,
    fakeCf,
    fakeProber,
  );

  const control = new ServiceControl(prisma, lifecycle, null, domains);
  const controlWithoutDomains = new ServiceControl(prisma, lifecycle, null, null);
  const settingsService = new ServiceAdminSettingsService(prisma);
  const previewService = new PreviewService(
    prisma,
    new ConfigService({ PUBLIC_ORIGIN: 'https://orbit.example.test' }),
    { enabled: true, lifecycle: world.lifecycle } as any,
    { enabled: true, problem: null },
    new PreviewRateLimiter(),
    lifecycle,
  );
  previewService.now = () => world.clock.now;

  const admin = await db.user.create({ data: { email: `admin-${RUN}@domains.invalid`, name: 'Admin', role: 'ADMIN', passwordHash: 'x' } });
  const ownerA = await db.user.create({ data: { email: `ownerA-${RUN}@domains.invalid`, name: 'OwnerA', role: 'MEMBER', passwordHash: 'x' } });
  const ownerB = await db.user.create({ data: { email: `ownerB-${RUN}@domains.invalid`, name: 'OwnerB', role: 'MEMBER', passwordHash: 'x' } });
  const tokens: Record<string, { id: string; email: string }> = {
    admin: { id: admin.id, email: admin.email },
    ownerA: { id: ownerA.id, email: ownerA.email },
    ownerB: { id: ownerB.id, email: ownerB.email },
  };

  @Module({
    controllers: [OwnerServiceController, ServiceAdminController, PreviewController, ServiceDomainEntryController],
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: ServiceAdminSettingsService, useValue: settingsService },
      { provide: ServiceControl, useValue: control },
      { provide: PreviewService, useValue: previewService },
      { provide: SERVICE_LIFECYCLE, useValue: lifecycle },
      { provide: SERVICE_DOMAINS, useValue: domains },
      ServiceDomainEntryGuard,
      ServicesAvailableGuard,
      JwtAuthGuard,
      AdminRoleGuard,
      Reflector,
      {
        provide: JwtService,
        useValue: {
          verifyAsync: async (token: string) => {
            const entry = tokens[token];
            if (!entry) throw new Error('invalid token');
            return { sub: entry.id, email: entry.email };
          },
        },
      },
    ],
  })
  class Harness {}

  app = await NestFactory.create(Harness, { logger: ['error'], abortOnError: false });
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api', { exclude: PREVIEW_PREFIX_EXCLUSIONS });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new WorkspaceAliasInterceptor(), new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  const makeService = async (
    accountId: string,
    name: string,
    opts: { state?: 'RUNNING' | 'STOPPED'; isPublic?: boolean; untilTurnedOff?: boolean; env?: Record<string, string> } = {},
  ) => {
    const id = randomUUID();
    const runStartedAt = opts.state === 'STOPPED' ? null : world.clock.now;
    const host = `p-3000-${id.replace(/-/g, '')}.orbitd.app`;
    const env = opts.env ?? {};
    const service = await db.managedService.create({
      data: {
        id,
        accountId,
        deploymentId: world.profile.environmentId,
        name,
        pvcName: `svc-${id}`,
        sourceKind: 'IMAGE',
        imageRef: 'ghcr.io/example/app:latest',
        command: 'node server.js',
        port: 3000,
        cpu: 250,
        memoryMiB: 1024,
        diskGiB: 4,
        state: opts.state ?? 'RUNNING',
        podName: opts.state === 'STOPPED' ? null : `svc-run-${id.slice(0, 8)}`,
        podIp: opts.state === 'STOPPED' ? null : '10.42.0.55',
        runStartedAt,
        releases: {
          create: {
            sequence: 1,
            state: 'LIVE',
            sourceKind: 'IMAGE',
            imageRef: 'ghcr.io/example/app:latest',
            command: 'node server.js',
            port: 3000,
            filesystemReadyAt: world.clock.now,
            liveAt: world.clock.now,
            components: [
              {
                name: 'web',
                preset: null,
                sourceKind: 'IMAGE',
                sourceSandboxId: null,
                imageRef: 'ghcr.io/example/app:latest',
                imageDigest: null,
                image: null,
                command: 'node server.js',
                user: null,
                runUser: null,
                port: 3000,
                healthPath: null,
                stopSignal: null,
                dependsOn: [],
                environment: env,
                requiredSecrets: [],
                url: true,
                rootDir: 'web',
                ready: true,
              },
            ],
          },
        },
      },
      include: { releases: true },
    });
    const relId = service.releases[0]!.id;
    await db.managedService.update({
      where: { id: service.id },
      data: { currentReleaseId: relId, targetReleaseId: relId },
    });
    const route = await db.managedSandboxRoute.create({
      data: {
        serviceId: service.id,
        port: 3000,
        host,
        visibility: opts.isPublic ? 'PUBLIC' : 'OWNER',
        publicUntil: opts.isPublic && !opts.untilTurnedOff ? new Date(world.clock.now.getTime() + 60 * 60_000) : null,
        publicUntilTurnedOff: Boolean(opts.isPublic && opts.untilTurnedOff),
        peerPublicKey: opts.state === 'STOPPED' ? null : 'aa'.repeat(32),
        peerRunStartedAt: runStartedAt,
      },
    });
    return { service, route };
  };

  // (1) Migration 2544 schema, partial unique index, and idempotency
  await t.test('(1) migration 2544 schema, partial unique index, and idempotency', async () => {
    const cols = (await sql.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'managed_service_domain'`,
    )).rows.map((r) => r.column_name).sort();
    for (const required of [
      'id', 'service_id', 'host', 'via', 'pending_via', 'state', 'verified', 'cloudflare_id',
      'retiring_cloudflare_ids', 'found', 'checked_at', 'next_check_at', 'live_at', 'changed_at',
      'previous_host', 'previous_variables', 'created_by_session_id',
    ]) {
      assert.equal(cols.includes(required), true, `missing column ${required}`);
    }
    // Idempotent re-apply
    await sql.query(MIGRATION);
  });

  // (2) Two apps waiting for one name, and the name moving between them
  await t.test('(2) two apps waiting for one name, and the name moving between them atomically', async () => {
    const appA = await makeService(ownerA.id, 'wait-a', { isPublic: true });
    const appB = await makeService(ownerB.id, 'wait-b', { isPublic: true });
    const host = 'shared.example.com';

    // No DNS record yet: both apps can add the same host without calling Cloudflare
    fakeDns.zones.set('example.com', { ns: { status: 'OK', values: ['ns1.example-dns.net'] } });
    const resA = await send(base, 'POST', `/api/services/${pub(appA.service.id)}/domain`, { bearer: 'ownerA', body: { host } });
    const resB = await send(base, 'POST', `/api/services/${pub(appB.service.id)}/domain`, { bearer: 'ownerB', body: { host } });
    assert.equal(resA.status, 200, resA.text);
    assert.equal(resB.status, 200, resB.text);
    assert.equal(resA.json.domain.state, 'WAITING_DNS');
    assert.equal(resB.json.domain.state, 'WAITING_DNS');
    assert.equal(fakeCf.created.length, 0, 'Cloudflare must not be called before DNS proof');

    // Point DNS to App A -> App A verifies, creates 1 Cloudflare hostname, goes LIVE; App B sees WRONG_CNAME
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appA.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });

    const checkA = await send(base, 'POST', `/api/services/${pub(appA.service.id)}/domain/check`, { bearer: 'ownerA' });
    assert.equal(checkA.status, 200, checkA.text);
    assert.equal(checkA.json.domain.state, 'LIVE');
    assert.equal(checkA.json.url, `https://${host}`);
    assert.equal(fakeCf.created.length, 1);

    const rowA1 = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appA.service.id } });
    assert.equal(rowA1.verified, true);
    assert.equal(rowA1.cloudflareId, 'cf-1');

    // DB partial unique index forbids a second verified row on the same host
    await assert.rejects(
      db.managedServiceDomain.update({ where: { serviceId: appB.service.id }, data: { verified: true, state: 'LIVE' } }),
      /managed_service_domain_host_verified_key/,
    );

    const checkBWrong = await send(base, 'POST', `/api/services/${pub(appB.service.id)}/domain/check`, { bearer: 'ownerB' });
    assert.equal(checkBWrong.json.domain.state, 'WAITING_DNS');
    assert.equal(checkBWrong.json.domain.found.cause, 'WRONG_CNAME');

    // Switch DNS to App B -> App B claims `shared.example.com` and reuses `cf-1` in one transaction!
    notices.length = 0;
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appB.route.host] } },
    });
    const checkBMove = await send(base, 'POST', `/api/services/${pub(appB.service.id)}/domain/check`, { bearer: 'ownerB' });
    assert.equal(checkBMove.status, 200, checkBMove.text);
    assert.equal(checkBMove.json.domain.state, 'LIVE');
    assert.equal(fakeCf.created.length, 1, 'Cloudflare custom hostname must be reused, not recreated');

    const rowA2 = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appA.service.id } });
    const rowB2 = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appB.service.id } });
    assert.equal(rowA2.verified, false);
    assert.equal(rowA2.state, 'DNS_CHANGED');
    assert.equal(rowA2.cloudflareId, null);
    assert.equal(rowB2.verified, true);
    assert.equal(rowB2.cloudflareId, 'cf-1');
    assert.equal(notices.some((n) => n.accountId === ownerA.id && n.notice.kind === 'DOMAIN_DNS_CHANGED'), true);
    assert.equal(notices.some((n) => n.accountId === ownerB.id && n.notice.kind === 'DOMAIN_LIVE'), true);
  });

  // (3) Failed name server changes nothing + 1-min mismatch confirm + poll intervals + 7-day pause & retry
  await t.test('(3) failed name server changes nothing; mismatch confirms after 1m; 7-day pause and Try again', async () => {
    const appS = await makeService(ownerA.id, 'ns-stability', { isPublic: true });
    const host = 'stable.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appS.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.add({ accountId: ownerA.id }, appS.service.id, host);
    let row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appS.service.id } });
    assert.equal(row.state, 'LIVE');

    // Transient NS failure: state stays LIVE, verified stays true, mismatchSince stays null, NO notice!
    notices.length = 0;
    fakeDns.zones.set('example.com', { ns: { status: 'ERROR', code: 'ETIMEOUT' } });
    await domains.checkDomain(appS.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appS.service.id } });
    assert.equal(row.state, 'LIVE');
    assert.equal(row.verified, true);
    assert.equal(row.mismatchSince, null);
    assert.equal(row.changedAt, null);
    assert.equal(notices.length, 0);

    // Authoritative NXDOMAIN / NO_RECORD: first check keeps LIVE and schedules 1-minute confirmation
    fakeDns.zones.set('example.com', { ns: { status: 'OK', values: ['ns1.example-dns.net'] } });
    await domains.checkDomain(appS.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appS.service.id } });
    assert.equal(row.state, 'LIVE', 'first mismatch must wait 1 minute before declaring DNS_CHANGED');
    assert.notEqual(row.mismatchSince, null);
    assert.equal(row.nextCheckAt!.getTime() - world.clock.now.getTime(), DOMAIN_MISMATCH_CONFIRM_MS);
    assert.equal(notices.length, 0);

    // Second check 1 minute later: flips to DNS_CHANGED and notifies once
    advance(DOMAIN_MISMATCH_CONFIRM_MS + 1_000);
    await domains.checkDomain(appS.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appS.service.id } });
    assert.equal(row.state, 'DNS_CHANGED');
    assert.notEqual(row.changedAt, null);
    assert.equal(notices.filter((n) => n.notice.kind === 'DOMAIN_DNS_CHANGED').length, 1);

    // Record comes back within 7 days -> returns to LIVE!
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appS.route.host] } },
    });
    await domains.checkDomain(appS.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appS.service.id } });
    assert.equal(row.state, 'LIVE');

    // WAITING_DNS poll cadence: 1m during first hour -> 10m after 1h -> PAUSED after 7 days -> Try again resumes
    const appW = await makeService(ownerA.id, 'wait-cadence', { isPublic: true });
    fakeDns.zones.set('example.com', { ns: { status: 'OK', values: ['ns1.example-dns.net'] } });
    await domains.add({ accountId: ownerA.id }, appW.service.id, 'cadence.example.com');
    let wRow = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appW.service.id } });
    assert.equal(wRow.nextCheckAt!.getTime() - world.clock.now.getTime(), DOMAIN_WAITING_FAST_MS);

    advance(DOMAIN_WAITING_FAST_WINDOW_MS + 1_000);
    await domains.checkDomain(appW.service.id, { manual: false });
    wRow = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appW.service.id } });
    assert.equal(wRow.state, 'WAITING_DNS');
    assert.equal(wRow.nextCheckAt!.getTime() - world.clock.now.getTime(), DOMAIN_WAITING_SLOW_MS);

    advance(DOMAIN_SEVEN_DAYS_MS);
    await domains.checkDomain(appW.service.id, { manual: false });
    wRow = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appW.service.id } });
    assert.equal(wRow.state, 'PAUSED');
    assert.equal(wRow.nextCheckAt, null);

    const retried = await send(base, 'POST', `/api/services/${pub(appW.service.id)}/domain/retry`, { bearer: 'ownerA' });
    assert.equal(retried.status, 200, retried.text);
    assert.equal(retried.json.domain.state, 'WAITING_DNS');
  });

  // (4) Private running/stopped neutral page, no sign-in/cookie/grant/redeem, wrong via refused, Orbit noindex, abuse report host, admin revoke
  await t.test('(4) private app running or stopped gives identical neutral page; no sign-in/grant/redeem; wrong path refused; Orbit noindex; abuse report; admin revoke', async () => {
    const appP = await makeService(ownerA.id, 'priv-app', { state: 'RUNNING', isPublic: false });
    const host = 'priv.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appP.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.add({ accountId: ownerA.id }, appP.service.id, host);

    // ServiceView marks private LIVE domain as displayState READY (§4.5)
    const privView = await send(base, 'GET', `/api/services/${pub(appP.service.id)}`, { bearer: 'ownerA' });
    assert.equal(privView.json.domain.state, 'LIVE');
    assert.equal(privView.json.domain.displayState, 'READY');

    // Forge a valid Orbit preview cookie for this owner & host: must be IGNORED on custom domains!
    const key = Buffer.from(world.profile.sandbox!.preview!.hmacKey, 'hex');
    const cookieVal = signPreviewCookie(key, {
      v: 1, routeId: appP.route.id, userId: ownerA.id, host,
      exp: Math.floor(world.clock.now.getTime() / 1000) + 3600,
    });
    const cookieHeader = `${PREVIEW_COOKIE}=${cookieVal}`;

    // Private RUNNING app -> authorize returns 403 stopped (never CHALLENGE, never ALLOW), stoppedPage returns neutral HTML & JSON
    const authPrivRunning = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host, accept: 'text/html', cookie: cookieHeader, 'x-orbit-preview-via': 'cloudflare' },
    });
    assert.equal(authPrivRunning.status, 403);
    assert.equal(authPrivRunning.headers['x-orbit-preview-action'], 'stopped');
    assert.equal(authPrivRunning.headers['x-orbit-preview-location'], undefined);

    const htmlPrivRunning = await send(base, 'GET', '/.orbit/stopped', {
      headers: { host, accept: 'text/html', 'x-orbit-preview-via': 'cloudflare' },
    });
    const jsonPrivRunning = await send(base, 'GET', '/.orbit/stopped?format=json', {
      headers: { host, accept: 'application/json', 'x-orbit-preview-via': 'cloudflare' },
    });
    assert.equal(htmlPrivRunning.status, 503);
    assert.match(htmlPrivRunning.text, /This site is not available right now/);
    assert.equal(/orbit/i.test(htmlPrivRunning.text), false, 'neutral HTML must contain no Orbit words');
    assert.equal(jsonPrivRunning.status, 503);
    assert.deepEqual(jsonPrivRunning.json, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'This site is not available right now. Please try again later.',
    });
    assert.equal('sessionUrl' in jsonPrivRunning.json, false);

    // Stop the private app -> MUST return byte-for-byte identical neutral HTML & JSON!
    await db.managedService.update({ where: { id: appP.service.id }, data: { state: 'STOPPED' } });
    const authPrivStopped = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host, accept: 'text/html', 'x-orbit-preview-via': 'cloudflare' },
    });
    const htmlPrivStopped = await send(base, 'GET', '/.orbit/stopped', {
      headers: { host, accept: 'text/html', 'x-orbit-preview-via': 'cloudflare' },
    });
    const jsonPrivStopped = await send(base, 'GET', '/.orbit/stopped?format=json', {
      headers: { host, accept: 'application/json', 'x-orbit-preview-via': 'cloudflare' },
    });
    assert.equal(authPrivStopped.status, 403);
    assert.equal(authPrivStopped.headers['x-orbit-preview-action'], 'stopped');
    assert.equal(htmlPrivStopped.text, htmlPrivRunning.text);
    assert.deepEqual(jsonPrivStopped.json, jsonPrivRunning.json);

    // grant and redeem REFUSE custom domain!
    await assert.rejects(previewService.grant(ownerA.id, { host }), (err: any) => err.getStatus?.() === 404);
    await assert.rejects(previewService.redeem(host, 'any-code', 'any-state', undefined), (err: any) => err.getStatus?.() === 401);

    // Bring app back RUNNING & PUBLIC (untilTurnedOff) -> custom domain opens ONLY on matching via!
    await db.managedService.update({ where: { id: appP.service.id }, data: { state: 'RUNNING' } });
    await db.managedSandboxRoute.update({
      where: { id: appP.route.id },
      data: { visibility: 'PUBLIC', publicUntil: null, publicUntilTurnedOff: true },
    });

    // Wrong via (`entry`) or missing via -> 404!
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host, accept: 'text/html', 'x-orbit-preview-via': 'entry' },
    })).status, 403); // auth_request maps NotFoundException -> 403 not-found
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host, accept: 'text/html' },
    })).headers['x-orbit-preview-action'], 'not-found');
    assert.equal((await send(base, 'GET', '/.orbit/domain-check', {
      headers: { host, 'x-orbit-preview-via': 'entry' },
    })).status, 404);

    // Right via (`cloudflare`) -> 200 ALLOW, indexable: 1, Orbit cookie stripped, X-Orbit-Preview-Route set to route.id
    const authPub = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host, accept: 'text/html', cookie: `${cookieHeader}; app_sid=keep`, 'x-orbit-preview-via': 'cloudflare' },
    });
    assert.equal(authPub.status, 200, authPub.text);
    assert.equal(authPub.headers['x-orbit-preview-route'], appP.route.id);
    assert.equal(authPub.headers['x-orbit-preview-public'], '1');
    assert.equal(authPub.headers['x-orbit-preview-indexable'], '1');
    assert.equal(authPub.headers.cookie, 'app_sid=keep');

    // `/.orbit/domain-check` with right via returns valid proof
    const checkEndpoint = await send(base, 'GET', '/.orbit/domain-check', {
      headers: { host, 'x-orbit-preview-via': 'cloudflare' },
    });
    assert.equal(checkEndpoint.status, 200, checkEndpoint.text);
    assert.equal(checkEndpoint.json.ok, true);
    assert.equal(checkEndpoint.json.via, 'cloudflare');
    assert.equal(checkEndpoint.json.proof, domains.proofFor(appP.service.id, host));

    // Orbit address stays working (never redirects), carries the SAME X-Orbit-Preview-Route, and is NOINDEX while custom domain is Live!
    const authOrbit = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: appP.route.host, accept: 'text/html' },
    });
    assert.equal(authOrbit.status, 200);
    assert.equal(authOrbit.headers['x-orbit-preview-route'], appP.route.id);
    assert.equal(authOrbit.headers['x-orbit-preview-indexable'], undefined, 'Orbit address must be noindex while domain is Live');

    // orbitd.cn alias also carries the exact same X-Orbit-Preview-Route!
    const authOrbitCn = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: appP.route.host.replace(/\.orbitd\.app$/, '.orbitd.cn'), accept: 'text/html' },
    });
    assert.equal(authOrbitCn.status, 200);
    assert.equal(authOrbitCn.headers['x-orbit-preview-route'], appP.route.id);

    // Orbit address refused when X-Orbit-Preview-Via is `entry`!
    const authOrbitEntry = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: appP.route.host, accept: 'text/html', 'x-orbit-preview-via': 'entry' },
    });
    assert.equal(authOrbitEntry.headers['x-orbit-preview-action'], 'not-found');

    // Abuse report keeps the reported custom host!
    const rep = await send(base, 'POST', '/.orbit/report', {
      headers: { host, accept: 'application/json', 'x-orbit-preview-via': 'cloudflare', 'x-real-ip': '198.51.100.77' },
      body: { reason: 'phishing', details: 'fake login' },
    });
    assert.equal(rep.status, 202, rep.text);
    const activity = await db.activity.findFirst({
      where: { type: 'preview.abuse_report' },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal((activity?.payload as Json).host, host);

    // Admin revoke of public access immediately closes the custom domain!
    const revoked = await send(base, 'POST', `/api/admin/services/routes/${pub(appP.route.id)}/revoke`, { bearer: 'admin' });
    assert.equal(revoked.status, 200);
    const authAfterRevoke = await send(base, 'GET', '/api/preview/authorize', {
      headers: { host, accept: 'text/html', 'x-orbit-preview-via': 'cloudflare' },
    });
    assert.equal(authAfterRevoke.status, 403);
    assert.equal(authAfterRevoke.headers['x-orbit-preview-action'], 'stopped');
  });

  // (5) Bare domain via entry, entry allowed list secret & zero DNS calls, and path migration
  await t.test('(5) entry allowed list refuses wrong secret, holds only allowed entry names without DNS, and handles path migration', async () => {
    const appBare = await makeService(ownerA.id, 'bare-entry', { isPublic: true });
    const bareHost = 'bare-entry.org';
    const token = serviceDomainTxtToken(appBare.service.id);

    fakeDns.zones.set('bare-entry.org', {
      ns: { status: 'OK', values: ['ns01.domaincontrol.com'] },
      a: { [bareHost]: { status: 'OK', values: [ENTRY_IP] } },
      txt: { [`_orbit.${bareHost}`]: { status: 'OK', values: [`orbit-app=${token}`] } },
    });
    const cfBefore = fakeCf.created.length;
    probeHandler = async () => ({ ok: true, via: 'entry' });
    const added = await send(base, 'POST', `/api/services/${pub(appBare.service.id)}/domain`, {
      bearer: 'ownerA',
      body: { host: bareHost },
    });
    assert.equal(added.status, 200, added.text);
    assert.equal(added.json.domain.state, 'LIVE');
    assert.equal(added.json.domain.via, 'entry');
    assert.equal(fakeCf.created.length, cfBefore, 'entry bare domain must not create a Cloudflare hostname');

    // Wrong / missing secret on GET /api/app-domains/entry/allowed -> 401 ENTRY_SECRET_INVALID
    const noAuth = await send(base, 'GET', '/api/app-domains/entry/allowed');
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.code, ENTRY_SECRET_INVALID);

    const wrongAuth = await send(base, 'GET', '/api/app-domains/entry/allowed', { bearer: 'wrong-secret' });
    assert.equal(wrongAuth.status, 401);
    assert.equal(wrongAuth.json.code, ENTRY_SECRET_INVALID);

    // Valid secret -> 200 with ONLY allowed entry hosts, and ZERO DNS queries!
    const dnsBefore = fakeDns.queryCount;
    const allowedRes = await send(base, 'GET', '/api/app-domains/entry/allowed', { bearer: ENTRY_SECRET });
    assert.equal(allowedRes.status, 200, allowedRes.text);
    assert.deepEqual(allowedRes.json, { hosts: [bareHost] });
    assert.equal(fakeDns.queryCount, dnsBefore, 'entry allowed list must never query DNS');

    // Authorize on bareHost: entry allowed, cloudflare refused!
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: bareHost, accept: 'text/html', 'x-orbit-preview-via': 'entry' },
    })).status, 200);
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: bareHost, accept: 'text/html', 'x-orbit-preview-via': 'cloudflare' },
    })).headers['x-orbit-preview-action'], 'not-found');

    // Migrate bareHost from entry -> cloudflare: while probe still answers via entry, BOTH paths are accepted!
    fakeDns.zones.set('bare-entry.org', {
      ns: { status: 'OK', values: ['ada.ns.cloudflare.com'] },
      a: { [bareHost]: { status: 'OK', values: ['104.21.40.1'] } },
      txt: { [`_orbit.${bareHost}`]: { status: 'OK', values: [`orbit-app=${token}`] } },
    });
    probeHandler = async () => ({ ok: true, via: 'entry' }); // new cloudflare path not serving yet
    await domains.checkDomain(appBare.service.id, { manual: true });
    const migrating = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appBare.service.id } });
    assert.equal(migrating.via, 'ENTRY');
    assert.equal(migrating.pendingVia, 'CLOUDFLARE');
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: bareHost, accept: 'text/html', 'x-orbit-preview-via': 'entry' },
    })).status, 200);
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: bareHost, accept: 'text/html', 'x-orbit-preview-via': 'cloudflare' },
    })).status, 200);

    // Once probe succeeds via cloudflare: via flips to CLOUDFLARE, entry is refused, and host leaves entry allowed list!
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.checkDomain(appBare.service.id, { manual: true });
    const migrated = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appBare.service.id } });
    assert.equal(migrated.via, 'CLOUDFLARE');
    assert.equal(migrated.pendingVia, null);
    assert.deepEqual((await send(base, 'GET', '/api/app-domains/entry/allowed', { bearer: ENTRY_SECRET })).json, { hosts: [] });
    assert.equal((await send(base, 'GET', '/api/preview/authorize', {
      headers: { host: bareHost, accept: 'text/html', 'x-orbit-preview-via': 'entry' },
    })).headers['x-orbit-preview-action'], 'not-found');
  });

  // (6) cloudflare_id kept until deletion succeeded (remove + account deletion)
  await t.test('(6) cloudflare_id is kept until Cloudflare deletion succeeds on remove and account deletion', async () => {
    const appDel = await makeService(ownerA.id, 'cf-cleanup', { isPublic: true });
    const host = 'cleanup.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appDel.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.add({ accountId: ownerA.id }, appDel.service.id, host);
    const cfId = (await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appDel.service.id } })).cloudflareId!;
    assert.ok(cfId);

    // Fail Cloudflare deletion -> remove clears host & verified, keeps previousHost AND keeps cloudflareId!
    fakeCf.failDelete = true;
    const removed = await send(base, 'DELETE', `/api/services/${pub(appDel.service.id)}/domain`, { bearer: 'ownerA' });
    assert.equal(removed.status, 200, removed.text);
    const afterRemove = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appDel.service.id } });
    assert.equal(afterRemove.state, 'REMOVED');
    assert.equal(afterRemove.host, null);
    assert.equal(afterRemove.verified, false);
    assert.equal(afterRemove.previousHost, host);
    assert.equal(afterRemove.cloudflareId, cfId, 'cloudflare_id must be kept while Cloudflare delete fails');

    // Cloudflare recovers -> sweep retries and clears cloudflareId!
    fakeCf.failDelete = false;
    advance(120_000);
    await domains.sweep();
    const afterSweep = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appDel.service.id } });
    assert.equal(afterSweep.cloudflareId, null);
    assert.equal(fakeCf.deleted.includes(cfId), true);

    // Account deletion refuses while Cloudflare deletion fails, then succeeds once Cloudflare recovers
    const victim = await db.user.create({ data: { email: `victim-${RUN}@domains.invalid`, name: 'Victim', role: 'MEMBER', passwordHash: 'x' } });
    const victimSvc = await makeService(victim.id, 'victim-app', { state: 'STOPPED', isPublic: true });
    const vHost = 'victim.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [vHost]: { status: 'OK', values: [victimSvc.route.host] } },
    });
    await domains.add({ accountId: victim.id }, victimSvc.service.id, vHost);
    const vCfId = (await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: victimSvc.service.id } })).cloudflareId!;
    // Simulate service already purged in k8s, only Cloudflare domain delete still failing
    await db.managedService.update({
      where: { id: victimSvc.service.id },
      data: { state: 'DELETED', deletedAt: world.clock.now, podName: null, reservedDiskGiB: 0 },
    });
    fakeCf.failDelete = true;
    await assert.rejects(
      purgeAccountServices(db, lifecycle, victim.id, domains),
      (err) => errCode(err) === 'ACCOUNT_SERVICES_LEFT',
    );
    assert.equal((await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: victimSvc.service.id } })).cloudflareId, vCfId);

    fakeCf.failDelete = false;
    await purgeAccountServices(db, lifecycle, victim.id, domains);
    assert.equal((await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: victimSvc.service.id } })).cloudflareId, null);
  });

  // (7) §4.4 variables set, restarted and put back; stopped app not started; removed host remembered
  await t.test('(7) variables updated with restart, reverted back, stopped app not started, and removed host remembered', async () => {
    const appV = await makeService(ownerA.id, 'vars-app', { state: 'RUNNING', isPublic: true });
    const orbitHost = appV.route.host;
    // Set initial env variables referencing the Orbit address
    await lifecycle.setEnvironment({ accountId: ownerA.id }, appV.service.id, 'web', {
      AUTH_URL: `https://${orbitHost}/auth/callback`,
      ALLOWED_ORIGINS: `https://${orbitHost},https://partner.example`,
      STATIC: 'unchanged',
    });

    const host = 'vars.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [orbitHost] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    const added = await send(base, 'POST', `/api/services/${pub(appV.service.id)}/domain`, { bearer: 'ownerA', body: { host } });
    assert.equal(added.status, 200, added.text);
    assert.deepEqual(added.json.domain.addressVariables, [
      {
        component: 'web',
        name: 'AUTH_URL',
        currentValue: `https://${orbitHost}/auth/callback`,
        suggestedValue: `https://${host}/auth/callback`,
      },
      {
        component: 'web',
        name: 'ALLOWED_ORIGINS',
        currentValue: `https://${orbitHost},https://partner.example`,
        suggestedValue: null,
      },
    ]);

    // Apply: updates AUTH_URL, leaves ALLOWED_ORIGINS untouched, restarts running app -> DEPLOYING
    const applied = await send(base, 'POST', `/api/services/${pub(appV.service.id)}/domain/variables`, {
      bearer: 'ownerA',
      body: { action: 'apply' },
    });
    assert.equal(applied.status, 200, applied.text);
    assert.equal(applied.json.state, 'DEPLOYING', 'running app must restart');
    const webAfterApply = applied.json.components.find((c: Json) => c.name === 'web');
    assert.equal(webAfterApply.environment.AUTH_URL, `https://${host}/auth/callback`);
    assert.equal(webAfterApply.environment.ALLOWED_ORIGINS, `https://${orbitHost},https://partner.example`);
    assert.equal(applied.json.domain.canRevertVariables, true);

    // Put the old values back: restores AUTH_URL and restarts!
    await db.managedService.update({ where: { id: appV.service.id }, data: { state: 'FAILED' } });
    const reverted = await send(base, 'POST', `/api/services/${pub(appV.service.id)}/domain/variables`, {
      bearer: 'ownerA',
      body: { action: 'revert' },
    });
    assert.equal(reverted.status, 200, reverted.text);
    assert.equal(reverted.json.state, 'DEPLOYING', 'revert must restart a failed app that was running');
    const webAfterRevert = reverted.json.components.find((c: Json) => c.name === 'web');
    assert.equal(webAfterRevert.environment.AUTH_URL, `https://${orbitHost}/auth/callback`);
    assert.equal(reverted.json.domain.canRevertVariables, false);

    // Stopped app: apply updates variable WITHOUT starting the app!
    await db.managedService.update({ where: { id: appV.service.id }, data: { state: 'STOPPED', podName: null, podIp: null } });
    const appliedStopped = await send(base, 'POST', `/api/services/${pub(appV.service.id)}/domain/variables`, {
      bearer: 'ownerA',
      body: { action: 'apply' },
    });
    assert.equal(appliedStopped.status, 200, appliedStopped.text);
    assert.equal(appliedStopped.json.state, 'STOPPED', 'stopped app must not be started');
    assert.equal(appliedStopped.json.components[0].environment.AUTH_URL, `https://${host}/auth/callback`);

    // Removing the domain remembers previousHost so AUTH_URL is flagged to go back to the Orbit address!
    const afterRemove = await send(base, 'DELETE', `/api/services/${pub(appV.service.id)}/domain`, { bearer: 'ownerA' });
    assert.equal(afterRemove.status, 200, afterRemove.text);
    assert.equal(afterRemove.json.domain.state, 'REMOVED');
    assert.equal(afterRemove.json.domain.previousHost, host);
    assert.equal(afterRemove.json.domain.addressVariables[0].name, 'AUTH_URL');
    assert.equal(afterRemove.json.domain.addressVariables[0].suggestedValue, `https://${orbitHost}/auth/callback`);
  });

  // (8) Feature hidden without settings, admin see & remove, tenant isolation, and runner approval cards
  await t.test('(8) feature hidden without settings; admin see & remove; tenant isolation; runner approval cards', async () => {
    const appH = await makeService(ownerA.id, 'hidden-check', { isPublic: true, untilTurnedOff: true });
    // Without ServiceDomains configured, ServiceView hides `domain` and every domain action is 404 SERVICE_DOMAINS_OFF
    const hiddenView = await controlWithoutDomains.get({ accountId: ownerA.id, runnerId: null }, appH.service.id);
    assert.equal('domain' in hiddenView, false, 'ServiceView must hide domain when settings are absent');
    await assert.rejects(
      controlWithoutDomains.addDomain({ accountId: ownerA.id, runnerId: null }, appH.service.id, { host: 'off.example.com' }),
      (err) => errCode(err) === SERVICE_DOMAINS_OFF,
    );

    // Add a domain with feature ON -> admin sees it in /admin/services/domains and /admin/services/routes
    const host = 'admin-view.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appH.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.add({ accountId: ownerA.id }, appH.service.id, host);

    // Tenant isolation: ownerB gets 404 on ownerA's service domain routes
    assert.equal((await send(base, 'POST', `/api/services/${pub(appH.service.id)}/domain`, { bearer: 'ownerB', body: { host: 'steal.example.com' } })).status, 404);
    assert.equal((await send(base, 'DELETE', `/api/services/${pub(appH.service.id)}/domain`, { bearer: 'ownerB' })).status, 404);
    assert.equal((await send(base, 'POST', `/api/services/${pub(appH.service.id)}/domain/check`, { bearer: 'ownerB' })).status, 404);
    assert.equal((await send(base, 'POST', `/api/services/${pub(appH.service.id)}/domain/retry`, { bearer: 'ownerB' })).status, 404);
    assert.equal((await send(base, 'POST', `/api/services/${pub(appH.service.id)}/domain/variables`, { bearer: 'ownerB', body: {} })).status, 404);

    // Non-admin refused on admin domain endpoints; admin sees & removes domain
    assert.equal((await send(base, 'GET', '/api/admin/services/domains', { bearer: 'ownerA' })).status, 403);
    assert.equal((await send(base, 'DELETE', `/api/admin/services/${pub(appH.service.id)}/domain`, { bearer: 'ownerA' })).status, 403);

    const adminDomains = await send(base, 'GET', '/api/admin/services/domains', { bearer: 'admin' });
    assert.equal(adminDomains.status, 200, adminDomains.text);
    assert.equal((adminDomains.json.domains as Json[]).some((d) => d.host === host && d.serviceId === pub(appH.service.id)), true);

    const adminRoutes = await send(base, 'GET', '/api/admin/services/routes', { bearer: 'admin' });
    const matchedRoute = (adminRoutes.json.routes as Json[]).find((r) => r.serviceId === pub(appH.service.id));
    assert.equal(matchedRoute?.domain?.host, host);

    notices.length = 0;
    const adminRemoved = await send(base, 'DELETE', `/api/admin/services/${pub(appH.service.id)}/domain`, { bearer: 'admin' });
    assert.equal(adminRemoved.status, 200, adminRemoved.text);
    assert.equal(adminRemoved.json.removed, true);
    assert.equal(notices.some((n) => n.accountId === ownerA.id && n.notice.kind === 'DOMAIN_REMOVED_BY_ADMIN'), true);

    // Runner door requires owner confirmation cards for domain add & remove (§5)
    const runner = await db.runner.create({
      data: { ownerId: ownerA.id, name: 'runner-dom', hostname: 'runner-dom', tokenHash: `h-${RUN}`, status: 'ONLINE' },
    });
    const session = await db.session.create({
      data: {
        ownerId: ownerA.id,
        assignedRunnerId: runner.id,
        title: 'dom-sess',
        prompt: 'add domain',
        permissionMode: 'AUTO',
        actualPermissionMode: 'AUTO',
      },
    });
    const runnerCaller = { accountId: ownerA.id, runnerId: runner.id, sessionHeader: session.id };
    await assert.rejects(
      control.addDomain(runnerCaller, appH.service.id, { host: 'agent.example.com' }),
      (err) => errCode(err) === SERVICE_APPROVAL_REQUIRED,
    );
    const addInput = await serviceCardInput(
      prisma, lifecycle,
      { ownerId: ownerA.id, runnerId: runner.id, sessionId: session.id },
      SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME,
      { serviceId: appH.service.id, host: 'agent.example.com' },
    );
    const addApproval = await db.approval.create({
      data: {
        sessionId: session.id,
        toolName: SERVICE_DOMAIN_ADD_APPROVAL_TOOL_NAME,
        input: addInput as any,
        status: 'ALLOWED',
        decidedById: ownerA.id,
      },
    });
    const runnerAdded = await control.addDomain(runnerCaller, appH.service.id, { host: 'agent.example.com', approvalId: addApproval.id });
    assert.equal(runnerAdded.domain?.host, 'agent.example.com');

    await assert.rejects(
      control.removeDomain(runnerCaller, appH.service.id),
      (err) => errCode(err) === SERVICE_APPROVAL_REQUIRED,
    );
    const rmInput = await serviceCardInput(
      prisma, lifecycle,
      { ownerId: ownerA.id, runnerId: runner.id, sessionId: session.id },
      SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME,
      { serviceId: appH.service.id },
    );
    const rmApproval = await db.approval.create({
      data: {
        sessionId: session.id,
        toolName: SERVICE_DOMAIN_REMOVE_APPROVAL_TOOL_NAME,
        input: rmInput as any,
        status: 'ALLOWED',
        decidedById: ownerA.id,
      },
    });
    const runnerRemoved = await control.removeDomain(runnerCaller, appH.service.id, rmApproval.id);
    assert.equal(runnerRemoved.domain, null);
  });

  // (9) Concurrency & fencing: slow DNS/Cloudflare check of an old name must never verify a new one or leak an orphan
  await t.test('(9) fenced writes: stale check after remove+add drops cleanly, deletes orphan Cloudflare hostname, and concurrent checks stay safe', async () => {
    // 9a: Stale DNS check after remove + add must not verify the new name
    const appRace = await makeService(ownerA.id, 'race-dns', { isPublic: true });
    const oldHost = 'mine.race-old.com';
    const victimHost = 'www.race-victim.com';
    fakeDns.zones.set('race-old.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [oldHost]: { status: 'OK', values: [appRace.route.host] } },
    });
    fakeDns.zones.set('race-victim.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
    });
    probeHandler = async () => ({ ok: false, kind: 'NO_ANSWER', reason: 'not ready' });

    const origQuery = fakeDns.queryAuthoritative.bind(fakeDns);
    let releaseDns!: () => void;
    const dnsGate = new Promise<void>((r) => { releaseDns = r; });
    let reachedDns!: () => void;
    const dnsReached = new Promise<void>((r) => { reachedDns = r; });
    let holdFirst = true;
    fakeDns.queryAuthoritative = async (apex: string) => {
      if (apex === 'race-old.com' && holdFirst) {
        holdFirst = false;
        reachedDns();
        await dnsGate;
      }
      return origQuery(apex);
    };

    const slowAdd = domains.add({ accountId: ownerA.id }, appRace.service.id, oldHost);
    await dnsReached;
    await domains.remove(appRace.service.id, { accountId: ownerA.id });
    await domains.add({ accountId: ownerA.id }, appRace.service.id, victimHost);
    releaseDns();
    await slowAdd;
    fakeDns.queryAuthoritative = origQuery;

    const afterRace = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appRace.service.id } });
    assert.equal(afterRace.host, victimHost);
    assert.equal(afterRace.verified, false, 'stale check of old host must never verify replacement host');
    assert.equal(afterRace.state, 'WAITING_DNS');

    // 9b: Cloudflare hostname created after remove+replace is deleted (orphan cleanup)
    const appOrphan = await makeService(ownerA.id, 'race-cf', { isPublic: true });
    const cfOld = 'cf-old.race-cf.com';
    const cfNew = 'cf-new.race-cf.com';
    fakeDns.zones.set('race-cf.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [cfOld]: { status: 'OK', values: [appOrphan.route.host] } },
    });
    const origCreate = fakeCf.create.bind(fakeCf);
    let releaseCf!: () => void;
    const cfGate = new Promise<void>((r) => { releaseCf = r; });
    let reachedCf!: () => void;
    const cfReached = new Promise<void>((r) => { reachedCf = r; });
    let createdOrphanId = '';
    fakeCf.create = async (h: string) => {
      const rec = await origCreate(h);
      if (h === cfOld) {
        createdOrphanId = rec.id;
        reachedCf();
        await cfGate;
      }
      return rec;
    };
    const slowCfAdd = domains.add({ accountId: ownerA.id }, appOrphan.service.id, cfOld);
    await cfReached;
    await domains.remove(appOrphan.service.id, { accountId: ownerA.id });
    await domains.add({ accountId: ownerA.id }, appOrphan.service.id, cfNew);
    releaseCf();
    await slowCfAdd;
    fakeCf.create = origCreate;

    assert.ok(createdOrphanId);
    assert.equal(fakeCf.deleted.includes(createdOrphanId), true, 'orphaned Cloudflare hostname must be deleted');
    const afterOrphan = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appOrphan.service.id } });
    assert.equal(afterOrphan.host, cfNew);
    assert.equal(afterOrphan.verified, false);
    assert.equal(afterOrphan.cloudflareId, null);

    // 9c: Concurrent Check now + sweep on the same row notifies LIVE only once and creates only one Cloudflare hostname
    const appConc = await makeService(ownerA.id, 'race-conc', { isPublic: true });
    const concHost = 'conc.example.com';
    fakeDns.zones.set('example.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [concHost]: { status: 'OK', values: [appConc.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await db.managedServiceDomain.create({
      data: {
        serviceId: appConc.service.id,
        host: concHost,
        state: 'WAITING_DNS',
        verified: false,
        waitingSince: world.clock.now,
        nextCheckAt: world.clock.now,
      },
    });
    notices.length = 0;
    const cfBefore = fakeCf.created.length;
    await Promise.all([
      domains.checkDomain(appConc.service.id, { manual: true }),
      domains.checkDomain(appConc.service.id, { manual: false }),
    ]);
    const concRow = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appConc.service.id } });
    assert.equal(concRow.state, 'LIVE');
    assert.equal(concRow.verified, true);
    assert.equal(fakeCf.created.length - cfBefore, 1, 'concurrent checks must create at most one Cloudflare hostname');
    assert.equal(notices.filter((n) => n.notice.serviceId === appConc.service.id && n.notice.kind === 'DOMAIN_LIVE').length, 1);
  });

  // (10) Outage vs wrong target on HTTPS probe of a Live domain
  await t.test('(10) probe outage (NO_ANSWER) keeps Live and retries soon; definite WRONG_TARGET leaves Live after 1m confirm', async () => {
    const appOut = await makeService(ownerA.id, 'outage-app', { isPublic: true });
    const host = 'app.outage-x.com';
    fakeDns.zones.set('outage-x.com', {
      ns: { status: 'OK', values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK', values: [appOut.route.host] } },
    });
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.add({ accountId: ownerA.id }, appOut.service.id, host);

    // Timeout / outage twice, a minute apart -> MUST stay LIVE, keep serving, send 0 notices, record reason & retry soon
    notices.length = 0;
    probeHandler = async () => ({ ok: false, reason: `Timed out connecting to https://${host}.` });
    await domains.checkDomain(appOut.service.id, { manual: false });
    advance(61_000);
    await domains.checkDomain(appOut.service.id, { manual: false });

    let row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appOut.service.id } });
    assert.equal(row.state, 'LIVE');
    assert.equal(row.verified, true);
    assert.equal(row.mismatchSince, null);
    assert.equal(notices.length, 0);
    assert.match(((row.found as Json)?.probeError) ?? '', /Timed out connecting/);
    assert.equal(row.nextCheckAt!.getTime() - world.clock.now.getTime(), DOMAIN_PROBE_OUTAGE_RETRY_MS);

    // Explicit NO_ANSWER (e.g. HTTP 503) also keeps LIVE
    probeHandler = async () => ({ ok: false, kind: 'NO_ANSWER', reason: `${host} returned HTTP 503.` });
    await domains.checkDomain(appOut.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appOut.service.id } });
    assert.equal(row.state, 'LIVE');
    assert.equal(notices.length, 0);

    // Definite WRONG_TARGET (another server answered): 1-min confirm then transitions to DNS_CHANGED and notifies once
    probeHandler = async () => ({ ok: false, kind: 'WRONG_TARGET', reason: `${host} answered, but not for this app.` });
    await domains.checkDomain(appOut.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appOut.service.id } });
    assert.equal(row.state, 'LIVE');
    assert.notEqual(row.mismatchSince, null);
    assert.equal(notices.length, 0);

    advance(DOMAIN_MISMATCH_CONFIRM_MS + 1_000);
    await domains.checkDomain(appOut.service.id, { manual: false });
    row = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appOut.service.id } });
    assert.equal(row.state, 'DNS_CHANGED');
    assert.equal(notices.filter((n) => n.notice.kind === 'DOMAIN_DNS_CHANGED').length, 1);
  });

  // (11) Seven-day window resets when returning from DNS_CHANGED -> PROVISIONING_CERT, and PAUSED clears nextCheckAt after CF delete
  await t.test('(11) fresh seven-day window on DNS_CHANGED recovery, and PAUSED clears nextCheckAt once Cloudflare deletion finishes', async () => {
    const appSeven = await makeService(ownerA.id, 'seven-days', { isPublic: true });
    const host = 'app.seven-x.com';
    const good = {
      ns: { status: 'OK' as const, values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK' as const, values: [appSeven.route.host] } },
    };
    const bad = {
      ns: { status: 'OK' as const, values: ['ns1.example-dns.net'] },
      cname: { [host]: { status: 'OK' as const, values: ['other.host'] } },
    };
    fakeDns.zones.set('seven-x.com', good);
    probeHandler = async () => ({ ok: true, via: 'cloudflare' });
    await domains.add({ accountId: ownerA.id }, appSeven.service.id, host);

    // Live for 30 days -> DNS breaks -> DNS returns (PROVISIONING_CERT, probe not ready yet) -> DNS breaks again
    advance(30 * 24 * 3600_000);
    fakeDns.zones.set('seven-x.com', bad);
    await domains.checkDomain(appSeven.service.id, { manual: false });
    advance(61_000);
    await domains.checkDomain(appSeven.service.id, { manual: false });
    assert.equal((await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appSeven.service.id } })).state, 'DNS_CHANGED');

    advance(600_000);
    fakeDns.zones.set('seven-x.com', good);
    probeHandler = async () => ({ ok: false, kind: 'NO_ANSWER', reason: 'certificate not there yet' });
    await domains.checkDomain(appSeven.service.id, { manual: false });
    const recovering = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appSeven.service.id } });
    assert.equal(recovering.state, 'PROVISIONING_CERT');
    assert.equal(recovering.waitingSince!.getTime(), world.clock.now.getTime(), 'waitingSince must reset on DNS_CHANGED -> PROVISIONING_CERT');

    advance(60_000);
    fakeDns.zones.set('seven-x.com', bad);
    await domains.checkDomain(appSeven.service.id, { manual: false });
    const stillProvisioning = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appSeven.service.id } });
    assert.notEqual(stillProvisioning.state, 'PAUSED', 'second change must get a fresh 7 days, not pause immediately');
    assert.ok(stillProvisioning.cloudflareId, 'cloudflareId must stay intact during fresh 7-day window');

    // Now let the fresh 7 days expire while Cloudflare delete fails once, then succeeds on sweep -> nextCheckAt MUST become null!
    advance(DOMAIN_SEVEN_DAYS_MS + 1_000);
    fakeCf.failDelete = true;
    await domains.checkDomain(appSeven.service.id, { manual: false });
    const pausedPending = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appSeven.service.id } });
    assert.equal(pausedPending.state, 'PAUSED');
    assert.equal(pausedPending.verified, false);
    assert.ok(pausedPending.cloudflareId, 'cloudflareId must stay until deletion succeeds');
    assert.notEqual(pausedPending.nextCheckAt, null, 'nextCheckAt schedules retry while CF delete is pending');

    fakeCf.failDelete = false;
    advance(120_000);
    await domains.sweep();
    const pausedDone = await db.managedServiceDomain.findUniqueOrThrow({ where: { serviceId: appSeven.service.id } });
    assert.equal(pausedDone.state, 'PAUSED');
    assert.equal(pausedDone.cloudflareId, null);
    assert.equal(pausedDone.nextCheckAt, null, 'PAUSED row must clear nextCheckAt once nothing is left to delete');

    // Another sweep after advancing time must NOT pick up the settled PAUSED row again
    const visitedBySweep: string[] = [];
    const origCheckDomain = domains.checkDomain.bind(domains);
    domains.checkDomain = async (serviceId, opts) => {
      visitedBySweep.push(serviceId);
      return origCheckDomain(serviceId, opts);
    };
    try {
      advance(10 * 60_000);
      await domains.sweep();
    } finally {
      domains.checkDomain = origCheckDomain;
    }
    assert.equal(
      visitedBySweep.includes(appSeven.service.id),
      false,
      'sweep must not keep visiting a settled PAUSED row',
    );
  });
});
