/**
 * The free-model trial for an administrator (free-model-trial.ts). An administrator can run the shared provider rows,
 * and every migrated database holds four of them that are no provider at all: the compatibility guards migrations 0080,
 * 0367, 0426 and 0436 parked on `opencode`, `antigravity`, `cursor` and `orbit` (no owner, enabled). None of those is a
 * model key. Held against the production apiserver — `build/main.js`, the whole AppModule — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, so the guard rows are the real ones:
 *
 *   1. an ADMIN with no signed-in engine, key or pool → eligible, and a freeTrial session is created;
 *   2. the same ADMIN once a shared enabled key exists → MODEL_KEY on the read and on session create; disabled, it
 *      counts no longer;
 *   3. a MEMBER, who can run no shared row: eligible with the guards and the shared key there, and creates a session.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/free-model-trial/free-model-trial-admin.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates, but for the one shared key, which it deletes.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { OPENCODE_FREE_DEFAULT_MODEL, toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A machine with OpenCode and nothing signed in. */
const NOTHING_SIGNED_IN = [
  { engine: 'claude', installed: true, version: '2.1.0', auth: 'no' },
  { engine: 'opencode', installed: true, version: '1.19.6', auth: 'unknown', openCodeNoKey: true },
];

test('the free-model trial for an administrator: the compatibility guard rows are no model key', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const jwtSecret = `free-trial-admin-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret);

  let n = 0;
  interface Owner { id: string; login: string; runnerId: string; workspaceId: string }
  /** An owner with no real model of their own, a runner with OpenCode, and a workspace on it. */
  async function owner(role: 'ADMIN' | 'MEMBER'): Promise<Owner> {
    const id = randomUUID();
    const email = `free-trial-admin-${role.toLowerCase()}-${RUN}-${(n += 1)}@free-trial.invalid`;
    await db.user.create({ data: { id, email, name: `free-trial ${role}`, role } });
    const runnerId = randomUUID();
    await db.runner.create({
      data: {
        id: runnerId, ownerId: id, name: `free-trial-admin-${RUN}-${(n += 1)}`, tokenHash: sha256(randomUUID()),
        status: 'ONLINE', lastHeartbeatAt: new Date(), engines: NOTHING_SIGNED_IN as never,
      },
    });
    const made = await db.workspace.create({
      data: { ownerId: id, runnerId, name: `free-trial-admin-${RUN}-${(n += 1)}`, workDir: `/home/orbit/admin-${n}` },
      select: { id: true },
    });
    return { id, login: await jwt.signAsync({ sub: id, email }), runnerId, workspaceId: made.id };
  }

  async function answer(who: Owner): Promise<{ eligible: unknown; reason: unknown }> {
    const reply = await call(server!, 'GET', `/api/free-model-trial?runnerId=${who.runnerId}`, who.login);
    assert.equal(reply.status, 200, reply.text.slice(0, 600));
    return { eligible: reply.json.eligible, reason: reply.json.reason };
  }
  const create = (who: Owner): Promise<Reply> =>
    call(server!, 'POST', '/api/sessions', who.login, {
      prompt: 'Explain this repository', workspaceId: who.workspaceId, freeTrial: true, freeTrialConsent: true,
    });
  async function createsATrialSession(who: Owner): Promise<void> {
    const reply = await create(who);
    assert.equal(reply.status, 201, reply.text.slice(0, 600));
    const row = (await sql.query(
      `SELECT "engine", "provider", "model", "free_trial" AS "freeTrial" FROM "session" WHERE "id" = $1::uuid`,
      [toUuid(reply.json.id)],
    )).rows[0];
    assert.deepEqual(row, { engine: 'opencode', provider: 'opencode', model: OPENCODE_FREE_DEFAULT_MODEL, freeTrial: true });
  }

  const admin = await owner('ADMIN');

  await t.test('1. an administrator with no engine, key or pool: eligible, past the guard rows, and creates a session', async () => {
    const guards = (await sql.query(
      `SELECT "slug" FROM "model_provider" WHERE "owner_id" IS NULL AND "enabled" ORDER BY "slug"`,
    )).rows.map((row) => row.slug);
    assert.deepEqual(guards, ['antigravity', 'cursor', 'grok', 'opencode', 'orbit', 'pi'], 'the migrated database holds the guard rows');
    assert.deepEqual(await answer(admin), { eligible: true, reason: null });
    await createsATrialSession(admin);
  });

  const shared = await db.modelProvider.create({
    data: {
      slug: `free-trial-shared-key-${RUN}`, label: 'DeepSeek', runtime: 'claude',
      baseUrl: 'https://api.deepseek.com/anthropic', apiKeyEnc: 'iv:tag:ct', ownerId: null, enabled: true,
    },
  });

  await t.test('2. a shared enabled key is the administrator\'s model key: MODEL_KEY, on the read and on create', async () => {
    assert.deepEqual(await answer(admin), { eligible: false, reason: 'MODEL_KEY' });
    const refused = await create(admin);
    assert.equal(refused.status, 409, refused.text.slice(0, 600));
    assert.deepEqual([refused.json.code, refused.json.reason], ['FREE_TRIAL_NOT_ELIGIBLE', 'MODEL_KEY']);
  });

  await t.test('3. a member runs no shared row: eligible with the guards and the shared key there', async () => {
    const member = await owner('MEMBER');
    assert.deepEqual(await answer(member), { eligible: true, reason: null });
    await createsATrialSession(member);
  });

  await db.modelProvider.update({ where: { id: shared.id }, data: { enabled: false } });
  assert.deepEqual(await answer(admin), { eligible: true, reason: null }, 'a disabled shared key is none');
  await db.modelProvider.delete({ where: { id: shared.id } });
});
