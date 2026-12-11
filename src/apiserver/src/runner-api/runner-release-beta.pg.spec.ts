/**
 * Self-managed beta hold over PostgreSQL (docs/runner-beta-updates-design.md §2):
 *
 * WHAT THIS DRIVES
 * ----------------
 * The real GET /api/runner/release, POST /api/runner/link/welcome, POST /api/runner/heartbeat (over the link
 * gateway's internal listener), and RunnersService.listRunners / getRunner against a disposable PostgreSQL.
 *
 * WHAT IT ASSERTS
 * ---------------
 *   (1) GET /api/runner/release reads the owner's User.preferences.acceptBetaUpdates (absent = off) and the
 *       runner's last reported Runner.version: holds a beta-off runner on beta.141 or 409 RUNNER_RELEASE_BETA_DECLINED
 *       (and upgrades to a published stable release when one exists), and immediately assigns the latest beta once
 *       acceptBetaUpdates is turned on (and holds again when turned back off).
 *   (2) Over the runner link, Welcome and HeartbeatAck (both full and quiet beats) read the same owner preference
 *       and runner version: they assign beta.141 when on beta.141, state no release when older than both betas, and
 *       immediately assign beta.150 once acceptBetaUpdates is turned on.
 *   (3) RunnersService.listRunners and getRunner attach betaHeld: { latest } only to held self-managed runners, and
 *       omit it for runners already at latest, for managed (Orbit Cloud) runners, and when Beta updates is on.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/runner-release-beta.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { json } from 'express';
import { type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { RunnerLinkErrorFilter } from '../common/runner-link-error.filter';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { MANAGED_RUNNER_BROWSER_GATE, MANAGED_RUNNER_BROWSER_OFF } from '../managed-runners/managed-runner-browser-gate';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { AttemptBudgetMeterService } from '../projects/attempt-budget-meter.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import { PushService } from '../push/push.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnersService } from '../runners/runners.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { ListEventsService } from '../task-lists/list-events.service';
import { ReferenceExpansionService } from '../tasks/reference-expansion';
import { TasksService } from '../tasks/tasks.service';
import { RunnerApiController } from './runner-api.controller';
import { RunnerAuthGuard } from './runner-auth.guard';
import { listenForRunnerLinkCalls } from './runner-link-call';
import { readRunnerLink, RUNNER_LINK, runnerLinkCredential, signRunnerLinkToken } from './runner-link-token';
import { RunnerLinkWelcomeController } from './runner-link-welcome.controller';
import { RunnerOrchestrationAuthorizer } from './runner-orchestration-authorizer';
import { RUNNER_RELEASE_BETA_DECLINED } from './runner-release';
import { RunnerReleaseController } from './runner-release.controller';
import { RunnerReleaseFeed } from './runner-release-feed';
import '../test-support/daemon-routes-over-http';

declare global {
  interface BigInt {
    toJSON(): string;
  }
}
BigInt.prototype.toJSON = function toJSON(this: bigint): string {
  return this.toString();
};

const PG_URL = process.env.COORDINATOR_PG_URL;
const skip = !PG_URL;

const BETA_LATEST = '0.1.261-beta.150';
const BETA_PREVIOUS = '0.1.261-beta.141';
const BETA_OLDER = '0.1.261-beta.130';
const STABLE_PREVIOUS = '0.1.260';
const GATEWAY_TOKEN = `beta-hold-gateway:${randomUUID()}`;

interface Answer {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

function send(port: number, method: string, pathname: string, headers: Record<string, string>, body?: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method,
        path: pathname,
        agent: false,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = text;
          try {
            parsed = text === '' ? null : JSON.parse(text);
          } catch {
            /* keep raw text */
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

async function standInForDl(latest: string, previous: string): Promise<{ base: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/dl/version.json') return reply(200, { version: latest, assets: {} });
    if (req.url === '/dl/previous/version.json') return reply(200, { version: previous, assets: {} });
    return reply(404, { message: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}/dl/`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('self-managed beta hold reads owner acceptBetaUpdates over HTTPS, the runner link, and GET /runners', {
  skip,
  concurrency: 1,
  timeout: 300_000,
}, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  process.env.DATABASE_URL = url;
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);

  const { privateKey } = generateKeyPairSync('ed25519');
  const link = readRunnerLink({
    signingKey: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), 'utf8').toString('base64'),
    linkUrl: 'wss://link.runner-beta.invalid',
    gatewayToken: GATEWAY_TOKEN,
  });
  assert.ok(link.config, `link config failed: ${link.problems.join('; ')}`);

  const dl = await standInForDl(BETA_LATEST, BETA_PREVIOUS);
  const feed = new RunnerReleaseFeed(dl.base, {
    log: { warn: () => undefined, error: () => undefined },
    policy: () => ({ policy: { rolloutPercent: 100, rollback: null, minimumVersion: null } }),
  });
  feed.published();
  await feed.settled();

  const push = { scheduleBadgeSync: () => undefined, notifySessionSettled: async () => undefined };
  const realtime = new RealtimeService(prisma as unknown as PrismaService, push as unknown as PushService);
  const queue = new QueueService(prisma as unknown as PrismaService, realtime);
  const sessions = new SessionsService(prisma as unknown as PrismaService, queue, realtime);
  const runnersService = new RunnersService(prisma as unknown as PrismaService, realtime, undefined, feed);

  @Module({
    controllers: [RunnerApiController, RunnerLinkWelcomeController, RunnerReleaseController],
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: QueueService, useValue: queue },
      { provide: SessionsService, useValue: sessions },
      { provide: RealtimeService, useValue: realtime },
      { provide: PushService, useValue: { scheduleBadgeSync: () => undefined, notifyEngineSignedOut: async () => undefined } },
      { provide: RunnerOrchestrationAuthorizer, useValue: { issue: async () => 'credential' } },
      { provide: ReferenceExpansionService, useValue: { expand: async (_owner: string, content?: string) => content } },
      { provide: ListEventsService, useValue: { appendFor: async (_tx: unknown, _id: string, content?: string) => content } },
      { provide: AttemptBudgetMeterService, useValue: { meterQuietly: async () => undefined } },
      { provide: ProjectAcceptanceService, useValue: {} },
      { provide: TasksService, useValue: {} },
      { provide: MergeReceiptService, useValue: {} },
      { provide: RUNNER_LINK, useValue: link },
      { provide: RunnerReleaseFeed, useValue: feed },
      { provide: MANAGED_RUNNER_BROWSER_GATE, useValue: MANAGED_RUNNER_BROWSER_OFF },
      RunnerAuthGuard,
    ],
  })
  class BetaHoldDoor {}

  const app: INestApplication = await NestFactory.create(BetaHoldDoor, { logger: false, abortOnError: false, bodyParser: false });
  app.use(json({ limit: '10mb' }));
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(
    new TransientDbConflictFilter(
      new RunnerLinkErrorFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter),
      httpAdapter,
    ),
  );
  await app.listen(0, '127.0.0.1');
  const doorUrl = await app.getUrl();
  const httpsPort = Number(doorUrl.slice(doorUrl.lastIndexOf(':') + 1));
  const linkServer = await listenForRunnerLinkCalls(
    app,
    { port: '0', host: '127.0.0.1' },
    { log: () => undefined, error: () => undefined },
  );
  assert.ok(linkServer);
  const linkPort = (linkServer.address() as AddressInfo).port;

  t.after(async () => {
    linkServer.closeAllConnections();
    await new Promise<void>((resolve) => linkServer.close(() => resolve()));
    await app.close().catch(() => undefined);
    await dl.close().catch(() => undefined);
    realtime.onModuleDestroy();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `beta-hold-${ownerId}@runner-beta.invalid`, name: 'owner', passwordHash: 'x' },
  });

  const prevToken = `prev-runner:${randomUUID()}`;
  const olderToken = `older-runner:${randomUUID()}`;
  const latestToken = `latest-runner:${randomUUID()}`;
  const managedToken = `managed-runner:${randomUUID()}`;
  const prevRunnerId = randomUUID();
  const olderRunnerId = randomUUID();
  const latestRunnerId = randomUUID();
  const managedRunnerId = randomUUID();
  const leaseOwner = randomUUID();

  await prisma.runner.createMany({
    data: [
      { id: prevRunnerId, ownerId, name: 'at-prev', tokenHash: sha256(prevToken), version: BETA_PREVIOUS, maxConcurrent: 4 },
      { id: olderRunnerId, ownerId, name: 'older', tokenHash: sha256(olderToken), version: BETA_OLDER, maxConcurrent: 4 },
      { id: latestRunnerId, ownerId, name: 'at-latest', tokenHash: sha256(latestToken), version: BETA_LATEST, maxConcurrent: 4 },
      { id: managedRunnerId, ownerId, name: 'Orbit Cloud', tokenHash: sha256(managedToken), version: BETA_OLDER, maxConcurrent: 4 },
    ],
  });
  await prisma.managedRunner.create({
    data: {
      ownerId,
      runnerId: managedRunnerId,
      clusterKey: 'test-cluster',
      namespace: 'orbit-managed',
      pvcName: `mr-data-${managedRunnerId}`,
    },
  });

  const linkHeadersFor = (runnerId: string, token: string): Record<string, string> => ({
    authorization: `Bearer ${GATEWAY_TOKEN}`,
    'x-orbit-runner-link-token': signRunnerLinkToken(
      link.config!,
      { runnerId, ownerId, cellId: 'cell-1', leaseOwner, credential: runnerLinkCredential(sha256(token)) },
      new Date(),
    ).token,
    'x-orbit-supported-providers': 'claude,codex',
  });

  await t.test('(1) GET /api/runner/release reads the owner acceptBetaUpdates preference and runner.version', async () => {
    // Owner preferences absent → off:
    const prevAns = await send(httpsPort, 'GET', `/api/runner/release?latest=${BETA_LATEST}&previous=${BETA_PREVIOUS}`, {
      authorization: `Bearer ${prevToken}`,
    });
    assert.equal(prevAns.status, 200, JSON.stringify(prevAns.body));
    assert.deepEqual(prevAns.body, {
      version: BETA_PREVIOUS,
      rollback: false,
      heldByRollout: false,
      betaDeclined: true,
      heldFrom: BETA_LATEST,
    });

    const olderAns = await send(httpsPort, 'GET', `/api/runner/release?latest=${BETA_LATEST}&previous=${BETA_PREVIOUS}`, {
      authorization: `Bearer ${olderToken}`,
    });
    assert.equal(olderAns.status, 409, JSON.stringify(olderAns.body));
    assert.equal(olderAns.body.code, RUNNER_RELEASE_BETA_DECLINED);
    assert.equal(
      olderAns.body.message,
      `This account does not take beta updates, so this runner stays on ${BETA_OLDER} until a stable release ships. Turn on Beta updates in Settings → General to update it now.`,
    );
    assert.equal(olderAns.body.betaDeclined, true);
    assert.equal(olderAns.body.heldFrom, BETA_LATEST);

    // Previous stable published → upgrades older runner to stable, still marks betaDeclined/heldFrom:
    const stablePrevAns = await send(httpsPort, 'GET', `/api/runner/release?latest=${BETA_LATEST}&previous=${STABLE_PREVIOUS}`, {
      authorization: `Bearer ${olderToken}`,
    });
    assert.equal(stablePrevAns.status, 200, JSON.stringify(stablePrevAns.body));
    assert.deepEqual(stablePrevAns.body, {
      version: STABLE_PREVIOUS,
      rollback: false,
      heldByRollout: false,
      betaDeclined: true,
      heldFrom: BETA_LATEST,
    });

    // Turn Beta updates ON → older runner gets latest beta with no betaDeclined:
    await prisma.user.update({ where: { id: ownerId }, data: { preferences: { acceptBetaUpdates: true } } });
    const onAns = await send(httpsPort, 'GET', `/api/runner/release?latest=${BETA_LATEST}&previous=${BETA_PREVIOUS}`, {
      authorization: `Bearer ${olderToken}`,
    });
    assert.equal(onAns.status, 200, JSON.stringify(onAns.body));
    assert.deepEqual(onAns.body, {
      version: BETA_LATEST,
      rollback: false,
      heldByRollout: false,
    });

    // Turn Beta updates back OFF → held again:
    await prisma.user.update({ where: { id: ownerId }, data: { preferences: { acceptBetaUpdates: false } } });
    const backOffAns = await send(httpsPort, 'GET', `/api/runner/release?latest=${BETA_LATEST}&previous=${BETA_PREVIOUS}`, {
      authorization: `Bearer ${olderToken}`,
    });
    assert.equal(backOffAns.status, 409, JSON.stringify(backOffAns.body));
    assert.equal(backOffAns.body.code, RUNNER_RELEASE_BETA_DECLINED);
  });

  await t.test('(2) runner link Welcome and HeartbeatAck mirror the beta hold, including quiet link beats', async () => {
    await prisma.user.update({ where: { id: ownerId }, data: { preferences: {} } });

    // Runner at previous beta → assigned previous beta on Welcome and HeartbeatAck.
    const prevWelcome = await send(linkPort, 'POST', '/api/runner/link/welcome', linkHeadersFor(prevRunnerId, prevToken), {
      sessionIds: [],
    });
    assert.equal(prevWelcome.status, 200, JSON.stringify(prevWelcome.body));
    assert.deepEqual(prevWelcome.body.release, { version: BETA_PREVIOUS, rollback: false });

    const beatBody = { status: 'ONLINE', idleCapacity: 4, version: BETA_PREVIOUS, leaseOwner, supervisedSessionIds: [] };
    const prevBeat1 = await send(linkPort, 'POST', '/api/runner/heartbeat', linkHeadersFor(prevRunnerId, prevToken), beatBody);
    assert.equal(prevBeat1.status, 201, JSON.stringify(prevBeat1.body));
    assert.deepEqual(prevBeat1.body.linkHints.release, { version: BETA_PREVIOUS, rollback: false });

    // Runner older than both betas → no release stated on Welcome or HeartbeatAck.
    const olderWelcome = await send(linkPort, 'POST', '/api/runner/link/welcome', linkHeadersFor(olderRunnerId, olderToken), {
      sessionIds: [],
    });
    assert.equal(olderWelcome.status, 200, JSON.stringify(olderWelcome.body));
    assert.equal('release' in olderWelcome.body, false, '409 case states no release on Welcome');

    const olderBeatBody = { status: 'ONLINE', idleCapacity: 4, version: BETA_OLDER, leaseOwner, supervisedSessionIds: [] };
    const olderBeat1 = await send(linkPort, 'POST', '/api/runner/heartbeat', linkHeadersFor(olderRunnerId, olderToken), olderBeatBody);
    assert.equal(olderBeat1.status, 201, JSON.stringify(olderBeat1.body));
    assert.equal('release' in olderBeat1.body.linkHints, false, '409 case states no release on full HeartbeatAck');

    // Second identical beat (quiet path) still states no release while off.
    const olderBeatQuietOff = await send(linkPort, 'POST', '/api/runner/heartbeat', linkHeadersFor(olderRunnerId, olderToken), olderBeatBody);
    assert.equal(olderBeatQuietOff.status, 201, JSON.stringify(olderBeatQuietOff.body));
    assert.equal('release' in olderBeatQuietOff.body.linkHints, false, '409 case states no release on quiet HeartbeatAck');

    // Flip acceptBetaUpdates on → quiet beat and Welcome immediately state BETA_LATEST.
    await prisma.user.update({ where: { id: ownerId }, data: { preferences: { acceptBetaUpdates: true } } });
    const olderBeatQuietOn = await send(linkPort, 'POST', '/api/runner/heartbeat', linkHeadersFor(olderRunnerId, olderToken), olderBeatBody);
    assert.equal(olderBeatQuietOn.status, 201, JSON.stringify(olderBeatQuietOn.body));
    assert.deepEqual(olderBeatQuietOn.body.linkHints.release, { version: BETA_LATEST, rollback: false });

    const olderWelcomeOn = await send(linkPort, 'POST', '/api/runner/link/welcome', linkHeadersFor(olderRunnerId, olderToken), {
      sessionIds: [],
    });
    assert.equal(olderWelcomeOn.status, 200, JSON.stringify(olderWelcomeOn.body));
    assert.deepEqual(olderWelcomeOn.body.release, { version: BETA_LATEST, rollback: false });
  });

  await t.test('(3) runner status carries betaHeld only on held self-managed runners', async () => {
    await prisma.user.update({ where: { id: ownerId }, data: { preferences: {} } });
    const offList = await runnersService.listRunners(ownerId);
    const byName = new Map(offList.map((r) => [r.name, r]));
    assert.deepEqual(byName.get('at-prev')?.betaHeld, { latest: BETA_LATEST });
    assert.deepEqual(byName.get('older')?.betaHeld, { latest: BETA_LATEST });
    assert.equal('betaHeld' in (byName.get('at-latest') ?? {}), false, 'already at latest beta');
    assert.equal('betaHeld' in (byName.get('Orbit Cloud') ?? {}), false, 'managed runner is excluded');

    assert.deepEqual((await runnersService.getRunner(ownerId, prevRunnerId)).betaHeld, { latest: BETA_LATEST });
    assert.equal('betaHeld' in (await runnersService.getRunner(ownerId, managedRunnerId)), false);

    await prisma.user.update({ where: { id: ownerId }, data: { preferences: { acceptBetaUpdates: true } } });
    const onList = await runnersService.listRunners(ownerId);
    for (const r of onList) {
      assert.equal('betaHeld' in r, false, `${r.name} should not be betaHeld when Beta updates is on`);
    }
  });
});
