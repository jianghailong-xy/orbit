/**
 * Agent-First Feishu setup handoff (docs/design/feishu-agent-setup.md; migration 2265), against real PostgreSQL,
 * the production apiserver (`build/main.js`), and the fake Feishu open platform (feishu/test-support/fake-open-platform.ts).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/feishu/feishu-setup-sessions.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { JwtService } from '@nestjs/jwt';
import {
  FEISHU_SETUP_OWNER_CHANNEL_ONLY,
  FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED,
} from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { FEISHU_TEST_OPEN_PLATFORM_ENV } from './feishu-open-platform';
import { FEISHU_TEST_TIME_SCALE_ENV } from './feishu-timing';
import { FakeOpenPlatform } from './test-support/fake-open-platform';

const URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY = `feishu-setup-${randomUUID()}`;
const RUN = randomUUID().slice(0, 8);

const APP_1 = {
  platform: 'LARK' as const,
  appId: `cli_${randomBytes(8).toString('hex')}`,
  appSecret: `secret-1-${RUN}-${randomUUID()}`,
  botName: 'Orbit Setup Bot',
};
const APP_2 = {
  platform: 'FEISHU' as const,
  appId: `cli_${randomBytes(8).toString('hex')}`,
  appSecret: `secret-2-${RUN}-${randomUUID()}`,
  botName: 'Orbit Second Bot',
};

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = await fn();
    if (val !== null) return val;
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition');
    await sleep(150);
  }
}

test('Agent-First Feishu setup handoff: secret-free staging, OWNER_INTERACTIVE approval, immediate connect, poll, and replace guard', {
  skip: !URL,
  concurrency: 1,
  timeout: 180_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);

  const platform = new FakeOpenPlatform();
  platform.addApp({ ...APP_1 });
  platform.addApp({ ...APP_2 });
  const platformUrl = await platform.start();

  const jwtSecret = `feishu-setup-jwt-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  const pats = new PatService(db as unknown as PrismaService);

  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await platform.stop();
    await db.$disconnect();
    await sql.end();
  });
  await verifyCoordinatorPgIdentity(sql);

  server = await startApiserver(url, jwtSecret, {
    PROVIDER_SECRET_KEY: process.env.PROVIDER_SECRET_KEY!,
    [FEISHU_TEST_OPEN_PLATFORM_ENV]: platformUrl,
    [FEISHU_TEST_TIME_SCALE_ENV]: '20',
    PUBLIC_ORIGIN: 'https://orbit.example.test',
    NODE_ENV: 'test',
  });
  const srv = server;

  const makeAccount = async (label: string) => {
    const user = await db.user.create({
      data: {
        email: `feishu-setup-${label}-${RUN}@test.invalid`,
        name: `Feishu Setup ${label}`,
        passwordHash: await hashPassword('pw-secret-12345'),
      },
    });
    const bearer = await jwt.signAsync({ sub: user.id, email: user.email, role: user.role });
    const issued = await pats.issue(user.id, { name: `pat-${label}-${RUN}`, scopes: [...PAT_SCOPES], expiresInDays: 7, createdVia: 'WEB' });
    return { user, bearer, pat: issued.token };
  };

  const ownerA = await makeAccount('a');
  const ownerB = await makeAccount('b');

  // 1. Unauthenticated secret-free staging performs ZERO Feishu HTTP calls.
  const requestsBefore = platform.requests.length;
  const started = await call(srv, 'POST', '/api/integrations/feishu/setup-sessions', undefined, {
    platform: APP_1.platform,
    appId: APP_1.appId,
  });
  assert.equal(started.status, 201, started.text);
  assert.equal(platform.requests.length, requestsBefore, 'staging makes zero outbound Feishu calls');
  const { userCode, approveUrl, pollToken } = started.json as { userCode: string; approveUrl: string; pollToken: string };
  assert.match(userCode, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.equal(approveUrl, `https://orbit.example.test/settings/integrations/feishu?setup=${userCode}`);

  // 2. Poll while PENDING.
  const pollPending = await call(srv, 'POST', '/api/integrations/feishu/setup-sessions/poll', undefined, { pollToken });
  assert.equal(pollPending.status, 200);
  assert.deepEqual(pollPending.json, { status: 'PENDING' });

  // 3. PAT and acting-session headers are refused on lookup & approve.
  const patLookup = await call(srv, 'GET', `/api/integrations/feishu/setup-sessions/${userCode}`, ownerA.pat);
  assert.equal(patLookup.status, 403, patLookup.text);
  const actingLookup = await call(
    srv,
    'GET',
    `/api/integrations/feishu/setup-sessions/${userCode}`,
    ownerA.bearer,
    undefined,
    { 'x-orbit-session-token': 'some-session' },
  );
  assert.equal(actingLookup.status, 403, actingLookup.text);
  assert.equal(actingLookup.json.code, FEISHU_SETUP_OWNER_CHANNEL_ONLY);

  // 4. Signed-in owner lookup succeeds.
  const lookup = await call(srv, 'GET', `/api/integrations/feishu/setup-sessions/${userCode.toLowerCase()}`, ownerA.bearer);
  assert.equal(lookup.status, 200, lookup.text);
  assert.equal(lookup.json.appId, APP_1.appId);
  assert.equal(lookup.json.platform, APP_1.platform);
  assert.equal(lookup.json.status, 'PENDING');
  assert.equal(lookup.json.existingApp, null);

  // 5. Wrong App Secret returns 400 and leaves setup session PENDING for retry.
  const wrongApprove = await call(srv, 'POST', `/api/integrations/feishu/setup-sessions/${userCode}/approve`, ownerA.bearer, {
    appSecret: 'wrong-secret',
  });
  assert.equal(wrongApprove.status, 400, wrongApprove.text);
  const stillPending = await call(srv, 'POST', '/api/integrations/feishu/setup-sessions/poll', undefined, { pollToken });
  assert.deepEqual(stillPending.json, { status: 'PENDING' });

  // 6. Real App Secret approves, saves app, and wakes FeishuLinkService immediately.
  const approved = await call(srv, 'POST', `/api/integrations/feishu/setup-sessions/${userCode}/approve`, ownerA.bearer, {
    appSecret: APP_1.appSecret,
  });
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.json.app.appId, APP_1.appId);

  // Owner B cannot view A's decided code.
  const otherLookup = await call(srv, 'GET', `/api/integrations/feishu/setup-sessions/${userCode}`, ownerB.bearer);
  assert.equal(otherLookup.status, 404, otherLookup.text);

  // Poll sees connectedReplicas >= 1 and botName once FeishuLinkService connects.
  const connected = await waitFor(async () => {
    const r = await call(srv, 'POST', '/api/integrations/feishu/setup-sessions/poll', undefined, { pollToken });
    if (r.status === 200 && r.json.status === 'APPROVED' && (r.json.connectedReplicas ?? 0) >= 1 && r.json.botName) {
      return r.json;
    }
    return null;
  });
  assert.equal(connected.botName, APP_1.botName);
  assert.equal(connected.ownerBound, false);
  assert.equal(connected.ownerNameReadable, false);

  // 7. Staging a different app requires confirmReplace: true, and replacing causes old pollToken to return REPLACED.
  const started2 = await call(srv, 'POST', '/api/integrations/feishu/setup-sessions', undefined, {
    platform: APP_2.platform,
    appId: APP_2.appId,
  });
  assert.equal(started2.status, 201, started2.text);
  const code2 = started2.json.userCode as string;

  const lookup2 = await call(srv, 'GET', `/api/integrations/feishu/setup-sessions/${code2}`, ownerA.bearer);
  assert.equal(lookup2.status, 200);
  assert.equal(lookup2.json.existingApp.appId, APP_1.appId);
  assert.equal(lookup2.json.existingApp.isSameApp, false);

  const blockedReplace = await call(srv, 'POST', `/api/integrations/feishu/setup-sessions/${code2}/approve`, ownerA.bearer, {
    appSecret: APP_2.appSecret,
  });
  assert.equal(blockedReplace.status, 409, blockedReplace.text);
  assert.equal(blockedReplace.json.code, FEISHU_SETUP_REPLACE_CONFIRM_REQUIRED);

  const okReplace = await call(srv, 'POST', `/api/integrations/feishu/setup-sessions/${code2}/approve`, ownerA.bearer, {
    appSecret: APP_2.appSecret,
    confirmReplace: true,
  });
  assert.equal(okReplace.status, 200, okReplace.text);

  const oldPollAfterReplace = await call(srv, 'POST', '/api/integrations/feishu/setup-sessions/poll', undefined, { pollToken });
  assert.equal(oldPollAfterReplace.status, 200);
  assert.deepEqual(oldPollAfterReplace.json, { status: 'REPLACED' });

  // 8. Secret never appears in server logs or poll responses.
  assert.ok(!server.output().includes(APP_1.appSecret), 'APP_1 secret must never appear in server logs');
  assert.ok(!server.output().includes(APP_2.appSecret), 'APP_2 secret must never appear in server logs');
});
