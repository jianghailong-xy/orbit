/**
 * The owner-only preview handshake against a real PostgreSQL migrated from empty:
 *   bash scripts/run-pg-spec.sh src/apiserver/src/preview/preview-auth.pg.spec.ts
 * The route and run Pod are SandboxWorld's real lifecycle fixtures; the target is checked against the edge's HMAC format.
 */
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConfigService } from '@nestjs/config';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { generateToken, sha256 } from '../common/crypto.util';
import type { Pod } from '../managed-runners/kube-client';
import { previewHost } from '../managed-runners/sandbox-preview';
import { sandboxRunPodName } from '../managed-runners/managed-sandbox-pods';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import {
  PREVIEW_CODE_MS,
  PREVIEW_COOKIE,
  PREVIEW_COOKIE_SECONDS,
  PREVIEW_NONCE_COOKIE,
  signPreviewCookie,
} from './preview-auth';
import { PreviewService } from './preview.service';

const PG_URL = process.env.COORDINATOR_PG_URL;
const ORIGIN = 'https://orbit.example.test';

async function refused(work: Promise<unknown>, status: number, code?: string): Promise<void> {
  await assert.rejects(work, (error: { getStatus?: () => number; getResponse?: () => unknown }) => {
    assert.equal(error.getStatus?.(), status, String(error));
    if (code) assert.equal((error.getResponse?.() as { code?: string }).code, code);
    return true;
  });
}

test('owner-only preview authorization and cross-origin handshake', { skip: !PG_URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const fixture = async () => {
    const w = await sandboxWorld(db, { previews: true });
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'the fixture cluster is ready');
    const ownerId = await w.account();
    const sessionId = await w.session(ownerId);
    const sandbox = await w.running(ownerId, sessionId);
    await w.lifecycle.previews.expose({ accountId: ownerId, sandboxId: sandbox.id, sessionId, port: 3000 });
    w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandbox.id), (pod) => { pod.status = { ...pod.status, podIP: '10.42.0.17' }; });
    const service = serviceFor(w);
    service.now = () => w.clock.now;
    const host = previewHost(sandbox.id, 3000, w.sandbox.preview!.domain);
    const route = await db.managedSandboxRoute.findUniqueOrThrow({ where: { host } });
    return { w, ownerId, sessionId, sandbox, service, host, route };
  };

  const challenge = async (service: PreviewService, host: string, rt = '/app?tab=one') => {
    const answer = await service.authorize({ host, method: 'GET', accept: 'text/html', cookie: undefined, rt });
    if (answer.kind !== 'CHALLENGE') assert.fail(`expected a sign-in challenge, got ${answer.kind}`);
    const location = new URL(answer.location);
    return { state: location.searchParams.get('state')!, nonce: answer.cookie.split(';')[0], location: answer.location };
  };

  const grant = async (service: PreviewService, ownerId: string, host: string, state: string) => {
    const answer = await service.grant(ownerId, { host, state });
    const target = new URL(answer.authorizationUrl);
    return { ...answer, code: target.searchParams.get('code')!, returnedState: target.searchParams.get('state')! };
  };

  await t.test('a missing, foreign, or session guest route is the same 404 and writes no code; the owner gets a 45-second hashed code', async () => {
    const f = await fixture();
    const strangerId = await f.w.account();
    const guestId = await f.w.account();
    await db.sessionGuest.create({ data: { sessionId: f.sessionId, ownerId: f.ownerId, userId: guestId } });
    const started = await challenge(f.service, f.host);
    assert.equal(started.location.startsWith(`${ORIGIN}/preview/open?`), true);
    assert.match(started.nonce, new RegExp(`^${PREVIEW_NONCE_COOKIE}=[A-Za-z0-9_-]{43}$`));

    for (const [who, userId, host] of [
      ['another account', strangerId, f.host], ['a session guest', guestId, f.host],
      ['a missing route', f.ownerId, 'missing.preview.invalid'],
    ] as const) {
      await refused(f.service.grant(userId, { host, state: started.state }), 404);
    }
    assert.equal(await db.managedSandboxRouteAuthCode.count(), 0);

    const granted = await grant(f.service, f.ownerId, f.host, started.state);
    const stored = await db.managedSandboxRouteAuthCode.findUniqueOrThrow({ where: { codeHash: sha256(granted.code) } });
    assert.notEqual(stored.codeHash, granted.code);
    assert.deepEqual([stored.routeId, stored.userId, stored.host, stored.nonceHash], [f.route.id, f.ownerId, f.host, sha256(started.nonce.split('=')[1])]);
    assert.equal(stored.expiresAt.getTime() - f.w.clock.now.getTime(), PREVIEW_CODE_MS);
    assert.equal(new URL(granted.authorizationUrl).host, f.host);
  });

  await t.test('the code needs its nonce, redeems once, expires, and redirects only to the signed relative path', async () => {
    const f = await fixture();
    const started = await challenge(f.service, f.host, '/deep/path?x=1#result');
    const granted = await grant(f.service, f.ownerId, f.host, started.state);
    const wrongNonce = `${PREVIEW_NONCE_COOKIE}=${generateToken(32)}`;
    await refused(f.service.redeem(f.host, granted.code, started.state, wrongNonce), 401, 'PREVIEW_HANDSHAKE_INVALID');
    assert.equal((await db.managedSandboxRouteAuthCode.findUniqueOrThrow({ where: { codeHash: sha256(granted.code) } })).consumedAt, null, 'a wrong nonce burns nothing');

    const opened = await f.service.redeem(f.host, granted.code, started.state, started.nonce);
    if (opened.kind !== 'OPEN') assert.fail(`expected an open, got ${opened.kind}`);
    assert.equal(opened.location, '/deep/path?x=1#result');
    assert.match(opened.cookie, new RegExp(`^${PREVIEW_COOKIE}=.*; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800$`));
    assert.match(opened.clearNonce, new RegExp(`^${PREVIEW_NONCE_COOKIE}=;.*Max-Age=0$`));
    assert.ok((await db.managedSandboxRouteAuthCode.findUniqueOrThrow({ where: { codeHash: sha256(granted.code) } })).consumedAt);
    await refused(f.service.redeem(f.host, granted.code, started.state, started.nonce), 401, 'PREVIEW_HANDSHAKE_INVALID');

    const second = await grant(f.service, f.ownerId, f.host, started.state);
    f.w.later(PREVIEW_CODE_MS + 1);
    await refused(f.service.redeem(f.host, second.code, started.state, started.nonce), 401, 'PREVIEW_HANDSHAKE_INVALID');
  });

  await t.test('two simultaneous redemptions of one nonce-bound code have exactly one winner', async () => {
    const f = await fixture();
    const started = await challenge(f.service, f.host);
    const granted = await grant(f.service, f.ownerId, f.host, started.state);
    const answers = await Promise.allSettled([
      f.service.redeem(f.host, granted.code, started.state, started.nonce),
      f.service.redeem(f.host, granted.code, started.state, started.nonce),
    ]);
    assert.deepEqual(answers.map((answer) => answer.status).sort(), ['fulfilled', 'rejected']);
    const loser = answers.find((answer) => answer.status === 'rejected') as PromiseRejectedResult;
    assert.equal(loser.reason.getStatus(), 401);
    assert.equal(await db.managedSandboxRouteAuthCode.count({ where: { codeHash: sha256(granted.code), consumedAt: { not: null } } }), 1);
  });

  await t.test('only the route owner’s cookie gets a signed target; tenant cookies survive, Orbit cookies do not, and WS Origin is checked', async () => {
    const f = await fixture();
    const started = await challenge(f.service, f.host);
    const granted = await grant(f.service, f.ownerId, f.host, started.state);
    const opened = await f.service.redeem(f.host, granted.code, started.state, started.nonce);
    if (opened.kind !== 'OPEN') assert.fail('the fixture did not open');
    const session = opened.cookie.split(';')[0];
    const cookie = `tenant=one; ${session}; ${PREVIEW_NONCE_COOKIE}=left; other=two`;
    const allowed = await f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie, upgrade: 'websocket', origin: `https://${f.host}` });
    if (allowed.kind !== 'ALLOW') assert.fail(`expected a target, got ${allowed.kind}`);
    assert.equal(allowed.cookie, 'tenant=one; other=two');
    const [payload, mac] = allowed.target.split('.');
    const target = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    assert.deepEqual(target, {
      namespace: f.w.kube.namespace, podIP: '10.42.0.17', port: 3000, peerPubKey: f.route.peerPublicKey,
      routeId: f.route.id, exp: Math.floor(f.w.clock.now.getTime() / 1000) + 30, auth: 'owner',
    });
    const key = Buffer.from(f.w.sandbox.preview!.hmacKey, 'hex');
    assert.equal(mac, createHmac('sha256', key).update(payload).digest('base64url'));

    for (const origin of ['https://evil.invalid', `https://${f.host}.evil.invalid`, 'null']) {
      await refused(f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie, upgrade: 'websocket', origin }), 401, 'PREVIEW_ORIGIN_REFUSED');
    }
    assert.equal((await f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie, upgrade: 'websocket' })).kind, 'ALLOW', 'non-browser upgrades have no Origin');
    await refused(f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie: `${session}; ${session}` }), 401, 'PREVIEW_AUTH_REQUIRED');
    const foreign = signPreviewCookie(key, {
      v: 1, routeId: f.route.id, userId: randomUUID(), host: f.host,
      exp: Math.floor(f.w.clock.now.getTime() / 1000) + PREVIEW_COOKIE_SECONDS,
    });
    await refused(f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie: `${PREVIEW_COOKIE}=${foreign}` }), 401, 'PREVIEW_AUTH_REQUIRED');
    f.w.later(PREVIEW_COOKIE_SECONDS * 1000 + 1000);
    await refused(f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie: session }), 401, 'PREVIEW_AUTH_REQUIRED');
  });

  await t.test('a direct client grant bootstraps its nonce cookie, then redeems only with that cookie', async () => {
    const f = await fixture();
    const granted = await f.service.grant(f.ownerId, { host: f.host, rt: '/from-client?x=1' });
    const target = new URL(granted.authorizationUrl);
    const code = target.searchParams.get('code')!;
    const state = target.searchParams.get('state')!;
    const first = await f.service.redeem(f.host, code, state, undefined);
    if (first.kind !== 'BIND') assert.fail(`a direct grant did not bind a nonce: ${first.kind}`);
    assert.equal(first.location, granted.authorizationUrl);
    assert.match(first.cookie, new RegExp(`^${PREVIEW_NONCE_COOKIE}=.*; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300$`));
    assert.equal((await db.managedSandboxRouteAuthCode.findUniqueOrThrow({ where: { codeHash: sha256(code) } })).consumedAt, null);
    await refused(f.service.redeem(f.host, code, state, `${PREVIEW_NONCE_COOKIE}=${generateToken(32)}`), 401);
    const second = await f.service.redeem(f.host, code, state, first.cookie.split(';')[0]);
    assert.deepEqual([second.kind, second.kind === 'OPEN' ? second.location : null], ['OPEN', '/from-client?x=1']);
  });

  await t.test('a stopped sandbox renders the session interstitial and never returns a target', async () => {
    const f = await fixture();
    await f.w.lifecycle.stop(f.ownerId, f.sandbox.id, 'OWNER');
    await f.w.drive(f.sandbox.id, 'STOPPED');
    for (const accept of ['text/html', 'application/json']) {
      const answer = await f.service.authorize({ host: f.host, method: 'GET', accept, cookie: undefined });
      if (answer.kind !== 'STOPPED') assert.fail(`expected stopped, got ${answer.kind}`);
      assert.match(answer.html, /This preview is stopped/);
      assert.equal(answer.navigation, accept === 'text/html');
      assert.ok(answer.html.includes(answer.sessionUrl));
      assert.ok(answer.sessionUrl.startsWith(`${ORIGIN}/sessions/`));
    }
    const page = await f.service.stoppedPage(f.host);
    assert.match(page.html, /Open the session/);
  });

  await t.test('a running route with no current Pod address is 503, not a signed target', async () => {
    const f = await fixture();
    const started = await challenge(f.service, f.host);
    const granted = await grant(f.service, f.ownerId, f.host, started.state);
    const opened = await f.service.redeem(f.host, granted.code, started.state, started.nonce);
    if (opened.kind !== 'OPEN') assert.fail('the fixture did not open');
    wWithoutPodAddress(f.w, f.sandbox.id);
    await refused(f.service.authorize({ host: f.host, method: 'GET', accept: '*/*', cookie: opened.cookie.split(';')[0] }), 503, 'PREVIEW_NOT_READY');
  });
});

function serviceFor(w: SandboxWorld): PreviewService {
  const runtime = { enabled: true, lifecycle: w.lifecycle } as unknown as SandboxRuntime;
  return new PreviewService(
    w.db as unknown as PrismaService,
    new ConfigService({ PUBLIC_ORIGIN: ORIGIN }),
    runtime,
    { enabled: true, problem: null },
  );
}

function wWithoutPodAddress(w: SandboxWorld, sandboxId: string): void {
  w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandboxId), (pod) => {
    if (pod.status) delete pod.status.podIP;
  });
}

