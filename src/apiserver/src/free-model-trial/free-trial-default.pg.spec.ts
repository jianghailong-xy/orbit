/**
 * The free-model trial in the workspace default (workspaces/trial-default.ts): what a new session that names no provider
 * starts on. Held against the production apiserver — `build/main.js`, the whole AppModule — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty. Each case is an owner of its own, and every session is made through
 * POST /sessions with no engine, provider or model:
 *
 *   1. no real model, trial accepted: the trial seed — OpenCode's built-in provider, the default free model pinned,
 *      `free_trial` true — in the workspace the trial was in (whatever free model that one ran), in one that never ran
 *      anything, and in one the request makes; not accepted: the floor, as before;
 *   2. a workspace whose last person-opened session is a trial, then a model key enabled: the key, no trial; the
 *      workspace payload says so too; the same with an engine newly signed in on its runner, with a pool, with a
 *      credential in the workspace's environment, and with a sign-in on another of the owner's runners only;
 *   3. an earlier session that was no trial keeps its say while its credential is still a real one, and loses it when
 *      it is not;
 *   4. the walk past the trials reads migration 0670's partial index;
 *   5. a trial session moved to the owner's own key is no trial any more; moved to another free model, it still is.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/free-model-trial/free-trial-default.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates.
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
import { encryptSecret } from '../providers/provider-crypto';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
process.env.PROVIDER_SECRET_KEY ??= 'free-trial-default-pg-spec';

const OPENCODE = { engine: 'opencode', installed: true, version: '1.19.6', auth: 'unknown', openCodeNoKey: true };
const signIns = (claude: 'yes' | 'no', codex: 'yes' | 'no') => [
  { engine: 'claude', installed: true, version: '2.1.0', auth: claude },
  { engine: 'codex', installed: true, version: '0.80.0', auth: codex },
  OPENCODE,
];
const NOTHING_SIGNED_IN = signIns('no', 'no');

test('a new session that names no provider: the free-model trial only while the owner has no real model', {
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

  const jwtSecret = `free-trial-default-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret);

  let n = 0;
  interface Owner { id: string; login: string; runnerId: string; workspaceId: string }
  async function runner(ownerId: string, engines: unknown): Promise<string> {
    const id = randomUUID();
    await db.runner.create({
      data: {
        id, ownerId, name: `free-trial-default-${RUN}-${(n += 1)}`, tokenHash: sha256(randomUUID()),
        status: 'ONLINE', lastHeartbeatAt: new Date(), engines: engines as never,
      },
    });
    return id;
  }
  async function workspace(ownerId: string, runnerId: string, env: Record<string, string> = {}): Promise<string> {
    const made = await db.workspace.create({
      data: { ownerId, runnerId, name: `free-trial-default-${RUN}-${(n += 1)}`, workDir: `/home/orbit/default-${n}`, env },
      select: { id: true },
    });
    return made.id;
  }
  /** An owner with no real model, a runner with OpenCode and nothing signed in, and a workspace on it. */
  async function owner(label: string): Promise<Owner> {
    const id = randomUUID();
    const email = `free-trial-default-${label}-${RUN}@free-trial.invalid`;
    await db.user.create({ data: { id, email, name: `free-trial ${label}`, role: 'MEMBER' } });
    const runnerId = await runner(id, NOTHING_SIGNED_IN);
    return { id, login: await jwt.signAsync({ sub: id, email }), runnerId, workspaceId: await workspace(id, runnerId) };
  }

  const create = async (who: Owner, body: Record<string, unknown> = {}) => {
    const reply: Reply = await call(server!, 'POST', '/api/sessions', who.login, {
      prompt: 'Explain this repository', workspaceId: who.workspaceId, ...body,
    });
    assert.equal(reply.status, 201, reply.text.slice(0, 600));
    const id = toUuid(reply.json.id);
    const row = (await sql.query(
      `SELECT "engine", "provider", "provider_builtin" AS "providerBuiltin", "model", "free_trial" AS "freeTrial",
              "workspace_id"::text AS "workspaceId"
         FROM "session" WHERE "id" = $1::uuid`,
      [id],
    )).rows[0];
    const { workspaceId, ...start } = row;
    return { id, workspaceId: workspaceId as string, start };
  };
  /** A trial session, accepted on this request; made a minute old, so what follows is newer. */
  async function trial(who: Owner, model?: string): Promise<void> {
    const made = await create(who, { freeTrial: true, freeTrialConsent: true, ...(model ? { model } : {}) });
    await age(made.id, 60);
  }
  const age = (id: string, seconds: number) =>
    sql.query(`UPDATE "session" SET "created_at" = now() - make_interval(secs => $2) WHERE "id" = $1::uuid`, [id, seconds]);
  const lastProvider = async (who: Owner) => {
    const reply = await call(server!, 'GET', `/api/workspaces/${who.workspaceId}`, who.login);
    assert.equal(reply.status, 200, reply.text.slice(0, 600));
    return [reply.json.lastEngine, reply.json.lastProvider, reply.json.lastModel];
  };
  async function key(who: Owner): Promise<string> {
    const slug = `free-trial-default-key-${RUN}-${(n += 1)}`;
    await db.modelProvider.create({
      data: {
        slug, label: 'DeepSeek', runtime: 'claude', baseUrl: 'https://api.deepseek.com/anthropic',
        apiKeyEnc: encryptSecret('sk-free-trial-default'), ownerId: who.id, enabled: true,
        models: [{ value: 'test-model', label: 'Test model' }],
      },
    });
    return slug;
  }
  const signIn = (runnerId: string, claude: 'yes' | 'no', codex: 'yes' | 'no') =>
    db.runner.update({ where: { id: runnerId }, data: { engines: signIns(claude, codex) as never } });

  const TRIAL_ROW = {
    engine: 'opencode', provider: 'opencode', providerBuiltin: true, model: OPENCODE_FREE_DEFAULT_MODEL, freeTrial: true,
  };
  const login = (engine: string) => ({ engine, provider: engine, providerBuiltin: true, freeTrial: false });
  /** The start without its model: a start on a real credential pins none of the trial's. */
  function assertReal(start: Record<string, unknown>, expected: Record<string, unknown>) {
    const { model, ...rest } = start;
    assert.deepEqual(rest, expected);
    assert.ok(!String(model ?? '').startsWith('opencode/'), `no free model on a real credential: ${String(model)}`);
  }

  await t.test('1. no real model and the trial accepted: a new session starts on the trial, the default model pinned', async () => {
    const a = await owner('seeded');
    assert.deepEqual(await lastProvider(a), ['claude', 'claude', null], 'not accepted: the floor');
    const unaccepted = await call(server!, 'POST', '/api/sessions', a.login, { prompt: 'Explain this repository', workspaceId: a.workspaceId });
    assert.deepEqual([unaccepted.status, unaccepted.json.code], [409, 'ENGINE_SIGNED_OUT'], unaccepted.text.slice(0, 600));

    await trial(a, 'opencode/hy4-flash-free');
    assert.deepEqual(await lastProvider(a), ['opencode', 'opencode', OPENCODE_FREE_DEFAULT_MODEL]);
    assert.deepEqual((await create(a)).start, TRIAL_ROW);

    const empty = { ...a, workspaceId: await workspace(a.id, a.runnerId) };
    assert.deepEqual((await create(empty)).start, TRIAL_ROW, 'a workspace that never ran anything');

    const made = await create(a, {
      workspaceId: undefined, assignedRunnerId: a.runnerId, newWorkspace: { workDir: `/home/orbit/made-${RUN}` },
    });
    assert.deepEqual(made.start, TRIAL_ROW, 'a workspace this request makes');
  });

  await t.test('2. a real model wins over a workspace whose last session was a trial', async (t2) => {
    await t2.test('a model key enabled', async () => {
      const a = await owner('key');
      await trial(a);
      const slug = await key(a);
      assert.deepEqual(await lastProvider(a), ['claude', slug, null]);
      assertReal((await create(a)).start, { engine: 'claude', provider: slug, providerBuiltin: false, freeTrial: false });
    });
    await t2.test('an engine newly signed in on the runner', async () => {
      const a = await owner('sign-in');
      await trial(a);
      await signIn(a.runnerId, 'no', 'yes');
      assert.deepEqual(await lastProvider(a), ['codex', 'codex', null]);
      assertReal((await create(a)).start, login('codex'));
    });
    await t2.test('an account pool', async () => {
      const a = await owner('pool');
      await trial(a);
      const slug = `free-trial-default-pool-${RUN}`;
      await db.providerPool.create({ data: { slug, label: 'Pool', ownerId: a.id } });
      assert.deepEqual(await lastProvider(a), ['claude', slug, null]);
    });
    await t2.test('a credential in the workspace environment', async () => {
      const a = await owner('env');
      await trial(a);
      await db.workspace.update({ where: { id: a.workspaceId }, data: { env: { OPENAI_API_KEY: 'sk-census' } } });
      assert.deepEqual(await lastProvider(a), ['codex', 'codex', null]);
      assertReal((await create(a)).start, login('codex'));
    });
    await t2.test('a sign-in on another runner only: that engine, never the trial', async () => {
      const a = await owner('elsewhere');
      await trial(a);
      await runner(a.id, signIns('no', 'yes'));
      assert.deepEqual(await lastProvider(a), ['codex', 'codex', null]);
    });
  });

  await t.test('3. an earlier session that was no trial keeps its say only while its credential is real', async () => {
    const a = await owner('earlier');
    const slug = await key(a);
    const earlier = await create(a, { provider: slug });
    await age(earlier.id, 600);
    await db.modelProvider.update({ where: { slug }, data: { enabled: false } });
    await trial(a);
    await signIn(a.runnerId, 'yes', 'no');
    assert.deepEqual((await lastProvider(a)).slice(0, 2), ['claude', 'claude'], 'its key is disabled: the sign-in');
    await db.modelProvider.update({ where: { slug }, data: { enabled: true } });
    assert.deepEqual((await lastProvider(a)).slice(0, 2), ['claude', slug], 'its key is back: the key it ran on');
    await db.modelProvider.update({ where: { slug }, data: { models: [] } });
    assert.deepEqual((await lastProvider(a)).slice(0, 2), ['claude', 'claude'], 'its key has no models: the sign-in');
    await signIn(a.runnerId, 'no', 'no');
    const other = await key(a);
    assert.deepEqual((await lastProvider(a)).slice(0, 2), ['claude', other], 'a key with no models is passed over for one that has some');
    await db.modelProvider.update({ where: { slug }, data: { models: [{ value: 'test-model', label: 'Test model' }] } });
    assertReal((await create(a)).start, { engine: 'claude', provider: slug, providerBuiltin: false, freeTrial: false });
  });

  await t.test('4. the walk past the trials reads the partial index', async () => {
    const plan = await sql.query(`
      BEGIN;
      SET LOCAL enable_seqscan = off;
      EXPLAIN (FORMAT JSON)
      WITH a(id) AS (SELECT unnest(ARRAY[gen_random_uuid()]))
      SELECT s.engine FROM a CROSS JOIN LATERAL (
        SELECT engine FROM "session"
         WHERE workspace_id = a.id AND task_id IS NULL AND parent_session_id IS NULL
           AND kind = 'CONVERSATION' AND opened_by = 'PERSON' AND NOT free_trial
         ORDER BY created_at DESC LIMIT 1) s;
      COMMIT;`);
    const text = JSON.stringify((plan as unknown as Array<{ rows: unknown[] }>).flatMap((r) => r.rows));
    assert.match(text, /session_workspace_person_opened_idx/);
  });

  await t.test("5. a trial session moved to the owner's own key is no trial any more, and the workspace follows it", async () => {
    const a = await owner('switched');
    const { id } = await create(a, { freeTrial: true, freeTrialConsent: true });
    const start = async () => (await sql.query(
      `SELECT "provider", "model", "free_trial" AS "freeTrial" FROM "session" WHERE "id" = $1::uuid`, [id],
    )).rows[0];
    const patch = async (body: Record<string, unknown>) => {
      const reply = await call(server!, 'PATCH', `/api/sessions/${id}/config`, a.login, body);
      assert.equal(reply.status, 200, reply.text.slice(0, 600));
    };
    await patch({ model: 'opencode/hy4-flash-free' });
    assert.deepEqual(await start(), { provider: 'opencode', model: 'opencode/hy4-flash-free', freeTrial: true }, 'another free model: still the trial');
    const slug = await key(a);
    await patch({ provider: slug, model: 'test-model' });
    assert.deepEqual(await start(), { provider: slug, model: 'test-model', freeTrial: false });
    assert.deepEqual(await lastProvider(a), ['opencode', slug, 'test-model']);
  });
});
