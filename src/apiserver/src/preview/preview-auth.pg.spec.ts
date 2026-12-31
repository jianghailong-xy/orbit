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
import { PREVIEW_ENDS_WITH, PREVIEW_OUTLIVES, sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import {
  PREVIEW_CODE_MS,
  PREVIEW_COOKIE,
  PREVIEW_COOKIE_SECONDS,
  PREVIEW_NONCE_COOKIE,
  signPreviewCookie,
} from './preview-auth';
import { PreviewService } from './preview.service';
import { PreviewRateLimiter } from './preview-rate-limiter';
import { SandboxAdminController } from '../managed-runners/sandbox-admin.controller';
import { AdminController } from '../users/admin.controller';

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

  const fixture = async (work = false) => {
    const w = await sandboxWorld(db, { previews: true });
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'the fixture cluster is ready');
    const ownerId = await w.account();
    if (work) {
      w.sandbox.preview!.domain = 'orbitd.app';
      await db.user.update({ where: { id: ownerId }, data: { signupSite: 'orbitd.work' } });
    }
    const sessionId = await w.session(ownerId);
    const sandbox = await w.running(ownerId, sessionId);
    const view = await w.lifecycle.previews.expose({ accountId: ownerId, sandboxId: sandbox.id, sessionId, port: 3000 });
    w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandbox.id), (pod) => { pod.status = { ...pod.status, podIP: '10.42.0.17' }; });
    const service = serviceFor(w);
    service.now = () => w.clock.now;
    const host = previewHost(sandbox.id, 3000, w.sandbox.preview!.domain);
    const route = await db.managedSandboxRoute.findUniqueOrThrow({ where: { host } });
    return { w, ownerId, sessionId, sandbox, service, host, route, view };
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

  const makePublic = async (f: Awaited<ReturnType<typeof fixture>>, minutes = 60) => {
    await db.sandboxDeploymentSetting.upsert({
      where: { id: 1 }, create: { id: 1, publicPreviews: true }, update: { publicPreviews: true },
    });
    await db.managedSandboxRoute.update({
      where: { id: f.route.id },
      data: {
        visibility: 'PUBLIC', pendingPublicApproval: false,
        publicUntil: new Date(f.w.clock.now.getTime() + minutes * 60_000),
      },
    });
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

  await t.test('a work account gets the same route through the alias with independent browser credentials', async () => {
    const f = await fixture(true);
    const alias = previewHost(f.sandbox.id, 3000, 'orbitd.cn');
    assert.equal(f.view.url, `https://${alias}`);
    const views = await f.w.lifecycle.previews.viewsOf([f.sandbox]);
    assert.equal(views.get(f.sandbox.id)?.[0].url, f.view.url);
    const started = await challenge(f.service, alias);
    assert.equal(new URL(started.location).origin, 'https://orbitd.work');
    const granted = await grant(f.service, f.ownerId, alias, started.state);
    assert.equal(new URL(granted.authorizationUrl).hostname, alias);
    await refused(f.service.redeem(f.host, granted.code, started.state, started.nonce), 401);
    const opened = await f.service.redeem(alias, granted.code, started.state, started.nonce);
    if (opened.kind !== 'OPEN') assert.fail('expected the alias to open');
    const request = { method: 'GET', accept: 'text/html', cookie: opened.cookie.split(';')[0] };
    assert.equal((await f.service.authorize({ ...request, host: alias })).kind, 'ALLOW');
    assert.equal((await f.service.authorize({ ...request, host: f.host })).kind, 'CHALLENGE');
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
    assert.equal(allowed.public, false);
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

  await t.test('a session that was ended shows the stopped page before and after its sandbox stops, and says to reopen it first', async () => {
    const f = await fixture();
    const read = async () => {
      const answer = await f.service.authorize({ host: f.host, method: 'GET', accept: 'text/html', cookie: undefined });
      return answer.kind === 'STOPPED' ? [answer.state, (await f.service.stoppedPage(f.host)).html] as const : [answer.kind, ''] as const;
    };
    const { finishedAt, endReason, completedAt, deletedAt, lastTurnOutcome, turnState } = await db.session.findUniqueOrThrow({ where: { id: f.sessionId } });
    const open = { finishedAt, endReason, completedAt, deletedAt, lastTurnOutcome, turnState };
    for (const [how, data] of Object.entries(PREVIEW_ENDS_WITH)) {
      await db.session.update({ where: { id: f.sessionId }, data: { ...open, ...data } });
      assert.equal((await f.w.row(f.sandbox.id)).state, 'RUNNING', `${how}: no sweep has stopped it yet`);
      const [state, html] = await read();
      assert.equal(state, 'STOPPED', how);
      assert.match(html, /This session was ended\. Open it in Orbit on the web and send it a message to reopen it \(restore it first if it is in Trash\), then choose Start again under Sandboxes\./, how);
    }
    for (const [how, data] of Object.entries(PREVIEW_OUTLIVES)) {
      await db.session.update({ where: { id: f.sessionId }, data: { ...open, ...data } });
      assert.equal((await read())[0], 'CHALLENGE', `${how}: still served`);
    }

    await db.session.update({ where: { id: f.sessionId }, data: { ...open, ...PREVIEW_ENDS_WITH['filed in Completed'] } });
    await f.w.sweepNow();
    await f.w.drive(f.sandbox.id, 'STOPPED');
    assert.match((await read())[1], /This session was ended\./);
    await db.session.update({ where: { id: f.sessionId }, data: open });
    const [state, html] = await read();
    assert.equal(state, 'STOPPED');
    assert.match(html, /Open its session in Orbit on the web, then choose Start again under Sandboxes\./, 'reopened: Start again is offered');
    assert.doesNotMatch(html, /This session was ended/);
  });

  await t.test('a stopped or failed page left open refreshes itself, and its refreshes start and wake nothing', async () => {
    const f = await fixture();
    const everything = async () => ({
      sandbox: await db.managedSandbox.findUniqueOrThrow({ where: { id: f.sandbox.id } }),
      route: await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: f.route.id } }),
      session: await db.session.findUniqueOrThrow({ where: { id: f.sessionId } }),
      turns: await db.conversationTurn.count({ where: { sessionId: f.sessionId } }),
      events: await db.managedSandboxEvent.count({ where: { sandboxId: f.sandbox.id } }),
      execs: await db.managedSandboxExec.count({ where: { sandboxId: f.sandbox.id } }),
      kubeWrites: f.w.cluster.calls.filter((call) => !/^(get|list)/.test(call.op)).length,
    });
    const refreshes = async (heading: RegExp) => {
      const before = await everything();
      for (let i = 0; i < 20; i += 1) {
        f.w.later(15_000);
        const answer = await f.service.authorize({ host: f.host, method: 'GET', accept: 'text/html', cookie: undefined });
        assert.equal(answer.kind, 'STOPPED');
        const { html } = await f.service.stoppedPage(f.host);
        assert.match(html, heading);
        assert.match(html, /<meta http-equiv="refresh" content="15">/);
      }
      assert.deepEqual(await everything(), before, 'five minutes of refreshes changed nothing');
    };
    // Its app failed to start on the present run.
    const { runStartedAt } = await f.w.row(f.sandbox.id);
    await db.managedSandboxRoute.update({
      where: { id: f.route.id },
      data: { startCommand: 'npm start', startFailure: 'exited', peerPublicKey: null, peerRunStartedAt: runStartedAt },
    });
    await refreshes(/This preview could not start/);
    await f.w.lifecycle.stop(f.ownerId, f.sandbox.id, 'OWNER');
    await f.w.drive(f.sandbox.id, 'STOPPED');
    await refreshes(/This preview is stopped/);

    // Started again by its owner, the same page's next refresh leaves it: the starting page, then the app's sign-in.
    await f.w.lifecycle.wake({ accountId: f.ownerId, sandboxId: f.sandbox.id, runsForSessionId: f.sessionId });
    assert.equal((await f.service.stoppedPage(f.host)).state, 'STARTING');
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

  await t.test('a public preview opens at once for a browser, a webhook POST and a JSON request', async () => {
    const f = await fixture();
    await makePublic(f);
    const opened = await f.service.authorize({
      host: f.host, method: 'GET', accept: 'text/html', cookie: 'tenant=one; __Host-orbit_public_ack=1',
    });
    if (opened.kind !== 'ALLOW') assert.fail(`expected a public target, got ${opened.kind}`);
    assert.equal(opened.cookie, 'tenant=one');
    const target = JSON.parse(Buffer.from(opened.target.split('.')[0], 'base64url').toString('utf8'));
    assert.equal(target.auth, 'public');
    assert.equal(opened.public, true);

    for (const input of [
      { method: 'GET', accept: 'text/html', cookie: undefined },
      { method: 'POST', accept: 'text/html', cookie: undefined },
      { method: 'POST', accept: 'application/json', cookie: undefined },
      { method: 'GET', accept: 'application/json', cookie: undefined },
    ]) {
      const answer = await f.service.authorize({ host: f.host, ...input });
      assert.equal(answer.kind, 'ALLOW', `${input.method} ${input.accept}`);
    }
  });

  await t.test('expiry and the administrator switch return a public route to owner-only refusal', async () => {
    const f = await fixture();
    await makePublic(f, 1);
    f.w.later(60_001);
    await refused(f.service.authorize({ host: f.host, method: 'GET', accept: 'application/json', cookie: undefined }), 401, 'PREVIEW_AUTH_REQUIRED');

    await db.managedSandboxRoute.update({ where: { id: f.route.id }, data: { publicUntil: new Date(f.w.clock.now.getTime() + 60_000) } });
    assert.equal((await f.service.authorize({ host: f.host, method: 'POST', accept: '*/*', cookie: undefined })).kind, 'ALLOW');
    await db.sandboxDeploymentSetting.update({ where: { id: 1 }, data: { publicPreviews: false } });
    await refused(f.service.authorize({ host: f.host, method: 'POST', accept: '*/*', cookie: undefined }), 401, 'PREVIEW_AUTH_REQUIRED');
  });

  await t.test('an administrator revokes one route or every route of an account, and serving refuses it', async () => {
    const one = await fixture();
    await makePublic(one);
    const admin = new SandboxAdminController(undefined as never, undefined as never, db as unknown as PrismaService);
    assert.deepEqual(await admin.revokePreview(one.route.id), { id: one.route.id, revoked: true });
    assert.ok((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: one.route.id } })).revokedAt);
    await refused(one.service.authorize({ host: one.host, method: 'POST', accept: '*/*', cookie: undefined }), 404);

    const account = await fixture();
    await makePublic(account);
    assert.deepEqual(await admin.revokeAccountPreviews(account.ownerId), { userId: account.ownerId, revoked: 1 });
    await refused(account.service.authorize({ host: account.host, method: 'POST', accept: '*/*', cookie: undefined }), 404);
  });

  await t.test('the real account-disable transaction revokes public routes immediately', async () => {
    const f = await fixture();
    await makePublic(f);
    const adminId = await f.w.account();
    await db.user.update({ where: { id: adminId }, data: { role: 'ADMIN' } });
    const admin = new AdminController(db as unknown as PrismaService, undefined as never, undefined as never);
    await admin.setDisabled({ ownerId: adminId, actorId: adminId, email: 'admin@preview.invalid', credential: { kind: 'LOGIN' } }, f.ownerId, { disabled: true });
    assert.ok((await db.managedSandboxRoute.findUniqueOrThrow({ where: { id: f.route.id } })).revokedAt);
    await refused(f.service.authorize({ host: f.host, method: 'POST', accept: '*/*', cookie: undefined }), 404);
  });

  await t.test('per-host and per-IP SharedRateLimiter budgets both return 429', async () => {
    const byHost = await fixture();
    byHost.service = serviceFor(byHost.w, new PreviewRateLimiter({ max: 2, windowMs: 60_000 }, { max: 100, windowMs: 60_000 }));
    await makePublic(byHost);
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await byHost.service.authorize({ host: byHost.host, method: 'POST', accept: '*/*', cookie: undefined, ip: '203.0.113.1' })).kind, 'ALLOW');
    }
    await refused(byHost.service.authorize({ host: byHost.host, method: 'POST', accept: '*/*', cookie: undefined, ip: '203.0.113.2' }), 429);

    const byIp = await fixture();
    byIp.service = serviceFor(byIp.w, new PreviewRateLimiter({ max: 100, windowMs: 60_000 }, { max: 1, windowMs: 60_000 }));
    await makePublic(byIp);
    assert.equal((await byIp.service.authorize({ host: byIp.host, method: 'POST', accept: '*/*', cookie: undefined, ip: '203.0.113.3' })).kind, 'ALLOW');
    await refused(byIp.service.authorize({ host: byIp.host, method: 'POST', accept: '*/*', cookie: undefined, ip: '203.0.113.3' }), 429);
  });

  await t.test('/.orbit/report stores an anonymous abuse report with a hashed visitor address', async () => {
    const f = await fixture();
    await makePublic(f);
    assert.match((await f.service.reportPage(f.host)).html, /<form method="post" action="\/.orbit\/report"/);
    assert.deepEqual(await f.service.report(f.host, 'phishing', 'asks for Orbit credentials', '203.0.113.4'), { accepted: true });
    const report = await db.activity.findFirstOrThrow({ where: { type: 'preview.abuse_report' }, orderBy: { createdAt: 'desc' } });
    assert.equal(report.actorId, null);
    const payload = report.payload as { routeId?: string; host?: string; reason?: string; details?: string; reporterIpHash?: string };
    assert.deepEqual([payload.routeId, payload.host, payload.reason, payload.details, payload.reporterIpHash], [f.route.id, f.host, 'phishing', 'asks for Orbit credentials', sha256('203.0.113.4')]);
    assert.match(f.service.reportReceivedPage().html, /Report received/);
  });

  await t.test('starting and failed sandbox previews render their interstitial pages without sign-in and leak no command, path, name or reason', async () => {
    const f = await fixture();
    const secretTitle = 'Confidential Payroll Session';
    const secretCmd = 'SECRET_KEY=topsecret123 npm run dev -- --port 3000';
    const secretCwd = '/mnt/worktree/private-subdir';
    const secretFailure = 'The preview app on port 3000 exited with code 1 before listening: ENOENT /mnt/worktree/private-subdir';
    const secretPath = '/internal/admin-route?key=xyz';
    await db.session.update({ where: { id: f.sessionId }, data: { title: secretTitle } });

    // 1. STARTING (waking or waiting on app start on the current run): starting page, auto-reloading, no secrets.
    await db.managedSandboxRoute.update({
      where: { id: f.route.id },
      data: { startCommand: secretCmd, startCwd: secretCwd, peerPublicKey: null, peerRunStartedAt: null, startFailure: null },
    });
    for (const state of ['QUEUED', 'WAKING', 'RUNNING'] as const) {
      await db.managedSandbox.update({ where: { id: f.sandbox.id }, data: { state } });
      const auth = await f.service.authorize({ host: f.host, method: 'GET', accept: 'text/html', cookie: undefined, rt: secretPath });
      assert.equal(auth.kind, 'STOPPED', state);
      assert.equal(auth.state, 'STARTING', state);
      const page = await f.service.stoppedPage(f.host);
      assert.equal(page.state, 'STARTING', state);
      assert.match(page.html, /<meta http-equiv="refresh" content="3">/);
      assert.match(page.html, /This preview is starting/);
      assert.match(page.html, /This page opens it when it is ready\./);
      for (const secret of [secretTitle, secretCmd, 'topsecret123', secretCwd, 'private-subdir', secretFailure, secretPath, 'admin-route']) {
        assert.equal(page.html.includes(secret), false, `${state} starting page leaked ${secret}`);
      }
    }

    // 2. FAILED (supervised command failed on this run): could-not-start page with session link, no secrets.
    const sb = await db.managedSandbox.findUniqueOrThrow({ where: { id: f.sandbox.id } });
    await db.managedSandboxRoute.update({
      where: { id: f.route.id },
      data: { peerPublicKey: null, peerRunStartedAt: sb.runStartedAt, startFailure: secretFailure },
    });
    await db.managedSandbox.update({
      where: { id: f.sandbox.id },
      data: { keptMountSessionId: f.sessionId, keptMountState: 'REFUSED', keptMountReason: 'CHECKOUT_GONE' },
    });
    const failedAuth = await f.service.authorize({ host: f.host, method: 'GET', accept: 'text/html', cookie: undefined, rt: secretPath });
    assert.equal(failedAuth.kind, 'STOPPED');
    assert.equal(failedAuth.state, 'FAILED');
    const failedPage = await f.service.stoppedPage(f.host);
    assert.equal(failedPage.state, 'FAILED');
    assert.match(failedPage.html, /This preview could not start/);
    assert.ok(failedPage.html.includes(failedPage.sessionUrl));
    for (const secret of [secretTitle, secretCmd, 'topsecret123', secretCwd, 'private-subdir', secretFailure, 'ENOENT', 'CHECKOUT_GONE', secretPath, 'admin-route']) {
      assert.equal(failedPage.html.includes(secret), false, `failed page leaked ${secret}`);
    }
  });

  await t.test('grant answers 404 while the person has previewsEnabled turned off in Settings', async () => {
    const f = await fixture();
    await db.user.update({ where: { id: f.ownerId }, data: { preferences: { previewsEnabled: false } } });
    await refused(f.service.grant(f.ownerId, { host: f.host }), 404);
    await db.user.update({ where: { id: f.ownerId }, data: { preferences: {} } });
    assert.ok((await f.service.grant(f.ownerId, { host: f.host })).authorizationUrl);
  });
});

function serviceFor(w: SandboxWorld, limits = new PreviewRateLimiter()): PreviewService {
  const runtime = { enabled: true, lifecycle: w.lifecycle } as unknown as SandboxRuntime;
  const service = new PreviewService(
    w.db as unknown as PrismaService,
    new ConfigService({ PUBLIC_ORIGIN: ORIGIN }),
    runtime,
    { enabled: true, problem: null },
    limits,
  );
  service.now = () => w.clock.now;
  return service;
}

function wWithoutPodAddress(w: SandboxWorld, sandboxId: string): void {
  w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandboxId), (pod) => {
    if (pod.status) delete pod.status.podIP;
  });
}
