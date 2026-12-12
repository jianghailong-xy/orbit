/**
 * POST /sessions with `freeTrial: true` (sessions.service.ts `create`, free-model-trial.ts): a free-model trial session,
 * with consent asked once per account. Held against the production apiserver — `build/main.js`, the whole AppModule —
 * over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty (migration 2144 included). Each case is an
 * owner of its own:
 *
 *   1. an eligible owner who has not accepted the trial: a trial create without `freeTrialConsent` is refused
 *      FREE_TRIAL_CONSENT_REQUIRED with nothing written; with it, the session is created on engine opencode, provider
 *      opencode (built-in), model opencode/deepseek-v4.1-flash-free and `free_trial` true, and the account's consent is
 *      recorded in the same request; the eligibility read and the session read say so; the next trial create of the same
 *      owner, with no consent in it, is created the same way and asks nothing; the consent keeps its first time; a
 *      session that made its workspace in the same request is a trial too; a session not asked as one is not;
 *   2. refusals that write nothing — no session, no consent: an owner with a real model (FREE_TRIAL_NOT_ELIGIBLE,
 *      MODEL_KEY, consent or not), a model outside the free list (FREE_MODEL_NOT_OFFERED, a dead free one included),
 *      a workspace whose environment carries an engine credential (FREE_TRIAL_NOT_ELIGIBLE, WORKSPACE_CREDENTIAL, one
 *      per credential bringsOwnEnvCredential reads), and an engine other than OpenCode (400);
 *   3. the eligibility read with that workspace answers not eligible, WORKSPACE_CREDENTIAL; the same owner's read
 *      without it, or with a workspace whose environment carries none, answers eligible; another account's workspace
 *      answers 404.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/free-model-trial/free-trial-session-create.pg.spec.ts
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

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A machine with OpenCode and nothing signed in: Claude Code signed out, Codex's probe without an answer. */
const NOTHING_SIGNED_IN = [
  { engine: 'claude', installed: true, version: '2.1.0', auth: 'no' },
  { engine: 'codex', installed: true, version: '0.80.0', auth: 'unknown' },
  { engine: 'opencode', installed: true, version: '1.19.6', auth: 'unknown', openCodeNoKey: true },
];

/** One environment per credential the engine sign-in preflight reads as a real model (bringsOwnEnvCredential). */
const CREDENTIAL_ENVS: Record<string, string>[] = [
  { ANTHROPIC_API_KEY: 'sk-ant-census' },
  { OPENAI_API_KEY: 'sk-census' },
  { KIMI_MODEL_NAME: 'kimi-k2', KIMI_MODEL_API_KEY: 'sk-kimi-census' },
  { GEMINI_API_KEY: 'gemini-census' },
  { CURSOR_API_KEY: 'cursor-census' },
];

test('POST /sessions freeTrial: a free-model trial session, with consent asked once per account', {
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

  const jwtSecret = `free-trial-create-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret);

  let n = 0;
  interface Owner { id: string; login: string; runnerId: string; workspaceId: string }
  /** An owner with no real model, a runner with OpenCode and nothing signed in, and a workspace on it. */
  async function owner(label: string, env: Record<string, string> = {}): Promise<Owner> {
    const id = randomUUID();
    const email = `free-trial-create-${label}-${RUN}-${(n += 1)}@free-trial.invalid`;
    await db.user.create({ data: { id, email, name: `free-trial ${label}`, role: 'MEMBER' } });
    const runnerId = randomUUID();
    await db.runner.create({
      data: {
        id: runnerId, ownerId: id, name: `free-trial-create-${RUN}-${(n += 1)}`, tokenHash: sha256(randomUUID()),
        status: 'ONLINE', lastHeartbeatAt: new Date(), engines: NOTHING_SIGNED_IN as never,
      },
    });
    const workspaceId = await workspace(id, runnerId, env);
    return { id, login: await jwt.signAsync({ sub: id, email }), runnerId, workspaceId };
  }
  async function workspace(ownerId: string, runnerId: string, env: Record<string, string>): Promise<string> {
    const made = await db.workspace.create({
      data: { ownerId, runnerId, name: `free-trial-${RUN}-${(n += 1)}`, workDir: `/home/orbit/free-trial-${n}`, env },
      select: { id: true, workDir: true },
    });
    await db.workspaceMachine.create({ data: { workspaceId: made.id, ownerId, runnerId, workDir: made.workDir! } });
    return made.id;
  }

  const create = (who: Owner, body: Record<string, unknown>): Promise<Reply> =>
    call(server!, 'POST', '/api/sessions', who.login, { prompt: 'Explain this repository', workspaceId: who.workspaceId, ...body });
  const eligibility = (who: Owner, query: string): Promise<Reply> =>
    call(server!, 'GET', `/api/free-model-trial?${query}`, who.login);
  const consentedAt = async (who: Owner): Promise<Date | null> =>
    (await sql.query(`SELECT "free_model_trial_consented_at" AS at FROM "user" WHERE "id" = $1::uuid`, [who.id])).rows[0].at;
  const sessionCount = async (who: Owner): Promise<number> =>
    Number((await sql.query(`SELECT count(*) AS n FROM "session" WHERE "owner_id" = $1::uuid`, [who.id])).rows[0].n);
  const sessionRow = async (id: string) =>
    (await sql.query(
      `SELECT "engine", "provider", "provider_builtin" AS "providerBuiltin", "model", "free_trial" AS "freeTrial"
         FROM "session" WHERE "id" = $1::uuid`,
      [toUuid(id)],
    )).rows[0];
  const TRIAL_ROW = {
    engine: 'opencode', provider: 'opencode', providerBuiltin: true, model: OPENCODE_FREE_DEFAULT_MODEL, freeTrial: true,
  };
  /** Refused with `code` (and `reason`), and nothing written for the owner: no session, no consent. */
  async function refusedWithNothingWritten(who: Owner, reply: Reply, status: number, code: string, reason?: string) {
    assert.equal(reply.status, status, reply.text.slice(0, 600));
    assert.equal(reply.json.code, code, reply.text.slice(0, 600));
    if (reason !== undefined) assert.equal(reply.json.reason, reason, reply.text.slice(0, 600));
    assert.equal(await sessionCount(who), 0, 'no session was written');
    assert.equal(await consentedAt(who), null, 'no consent was recorded');
  }

  await t.test('1. consent is asked once: refused without it, recorded with the first trial session, never asked again', async () => {
    const a = await owner('consent');
    const before = await eligibility(a, `runnerId=${a.runnerId}&workspaceId=${a.workspaceId}`);
    assert.equal(before.status, 200, before.text);
    assert.equal(before.json.eligible, true, before.text);
    assert.equal(before.json.consented, false, 'not accepted yet');

    await refusedWithNothingWritten(a, await create(a, { freeTrial: true }), 409, 'FREE_TRIAL_CONSENT_REQUIRED');

    const first = await create(a, { freeTrial: true, freeTrialConsent: true });
    assert.equal(first.status, 201, first.text.slice(0, 600));
    assert.equal(first.json.freeTrial, true, 'the create answer carries the marker');
    assert.deepEqual(await sessionRow(first.json.id), TRIAL_ROW);
    const accepted = await consentedAt(a);
    assert.ok(accepted instanceof Date, 'the consent is recorded with the session');

    const after = await eligibility(a, `runnerId=${a.runnerId}`);
    assert.equal(after.json.eligible, true, 'still without a real model');
    assert.equal(after.json.consented, true, 'the read says the account has accepted');
    const detail = await call(server!, 'GET', `/api/sessions/${first.json.id}`, a.login);
    assert.equal(detail.status, 200, detail.text.slice(0, 600));
    assert.equal(detail.json.freeTrial, true, 'the session read carries the marker');

    // A later new session of the same owner: no consent in the request, nothing asked.
    const second = await create(a, { freeTrial: true });
    assert.equal(second.status, 201, second.text.slice(0, 600));
    assert.deepEqual(await sessionRow(second.json.id), TRIAL_ROW);
    const again = await create(a, { freeTrial: true, freeTrialConsent: true, model: 'opencode/hy4-flash-free' });
    assert.equal(again.status, 201, again.text.slice(0, 600));
    assert.deepEqual(await sessionRow(again.json.id), { ...TRIAL_ROW, model: 'opencode/hy4-flash-free' }, 'a free model it names is pinned');
    assert.equal((await consentedAt(a))?.getTime(), accepted.getTime(), 'the consent keeps its first time');

    // The path that makes its workspace in the same request shares the rule.
    const made = await call(server!, 'POST', '/api/sessions', a.login, {
      prompt: 'Explain this repository', assignedRunnerId: a.runnerId, newWorkspace: { workDir: `/home/orbit/made-${RUN}` }, freeTrial: true,
    });
    assert.equal(made.status, 201, made.text.slice(0, 600));
    assert.equal(made.json.createdWorkspace, true);
    assert.deepEqual(await sessionRow(made.json.id), TRIAL_ROW);

    // A session not asked as a trial is none, on OpenCode too.
    const plain = await create(a, { engine: 'opencode' });
    assert.equal(plain.status, 201, plain.text.slice(0, 600));
    assert.equal(plain.json.freeTrial, false);
    assert.equal((await sessionRow(plain.json.id)).freeTrial, false);
    assert.equal(await sessionCount(a), 5);
  });

  await t.test('2. an ineligible owner, a model outside the list, a workspace credential, another engine: refused, nothing written', async () => {
    const keyed = await owner('model-key');
    await db.modelProvider.create({
      data: {
        slug: `free-trial-create-key-${RUN}-${(n += 1)}`, label: 'DeepSeek', runtime: 'claude',
        baseUrl: 'https://api.deepseek.com/anthropic', apiKeyEnc: 'iv:tag:ct', ownerId: keyed.id, enabled: true,
      },
    });
    for (const consent of [false, true]) {
      await refusedWithNothingWritten(
        keyed, await create(keyed, { freeTrial: true, freeTrialConsent: consent }), 409, 'FREE_TRIAL_NOT_ELIGIBLE', 'MODEL_KEY',
      );
    }

    const picky = await owner('model');
    for (const model of ['opencode/beam-free', 'opencode/big-pickle-2', 'anthropic/claude-sonnet-4-5']) {
      await refusedWithNothingWritten(picky, await create(picky, { freeTrial: true, freeTrialConsent: true, model }), 400, 'FREE_MODEL_NOT_OFFERED');
    }
    for (const engine of ['claude', 'codex']) {
      const reply = await create(picky, { freeTrial: true, freeTrialConsent: true, engine });
      assert.equal(reply.status, 400, reply.text.slice(0, 600));
      assert.equal(await sessionCount(picky), 0);
    }

    for (const env of CREDENTIAL_ENVS) {
      const holder = await owner(`env-${Object.keys(env)[0].toLowerCase()}`, env);
      await refusedWithNothingWritten(
        holder, await create(holder, { freeTrial: true, freeTrialConsent: true }), 409, 'FREE_TRIAL_NOT_ELIGIBLE', 'WORKSPACE_CREDENTIAL',
      );
      // 3. The eligibility read with that workspace answers the same, so the card is never shown there.
      const there = await eligibility(holder, `workspaceId=${holder.workspaceId}`);
      assert.equal(there.status, 200, there.text);
      assert.deepEqual([there.json.eligible, there.json.reason], [false, 'WORKSPACE_CREDENTIAL'], JSON.stringify(env));
      const onRunner = await eligibility(holder, `runnerId=${holder.runnerId}&workspaceId=${holder.workspaceId}`);
      assert.deepEqual([onRunner.json.eligible, onRunner.json.reason], [false, 'WORKSPACE_CREDENTIAL']);
      const asOwner = await eligibility(holder, `runnerId=${holder.runnerId}`);
      assert.deepEqual([asOwner.json.eligible, asOwner.json.reason], [true, null], 'the owner, asked without the workspace, is eligible');
    }
  });

  await t.test('3. the eligibility read with a workspace: one without a credential is eligible, another account\'s is 404', async () => {
    // Kimi needs its model switch beside the key: the key alone is no credential (bringsOwnEnvCredential).
    const half = await owner('kimi-key-alone', { KIMI_MODEL_API_KEY: 'sk-kimi-census', ORBIT_NOTE: 'x' });
    const read = await eligibility(half, `workspaceId=${half.workspaceId}`);
    assert.equal(read.status, 200, read.text);
    assert.deepEqual([read.json.eligible, read.json.reason, read.json.consented], [true, null, false]);

    const stranger = await owner('stranger');
    assert.equal((await eligibility(stranger, `workspaceId=${half.workspaceId}`)).status, 404, 'another account\'s workspace');
    assert.equal((await eligibility(stranger, `runnerId=${stranger.runnerId}&workspaceId=${half.workspaceId}`)).status, 404);
    assert.equal(
      (await eligibility(half, `runnerId=${stranger.runnerId}&workspaceId=${half.workspaceId}`)).status, 400,
      'a workspace and a runner that disagree',
    );
  });

  await t.test('eligibility defaults to primary AUTO and honors a non-primary active attachment', async () => {
    const a = await owner('machine-eligibility');
    const secondary = await db.runner.create({
      data: { ownerId: a.id, name: 'Secondary machine', tokenHash: sha256(randomUUID()), engines: [] },
    });
    const attachment = await db.workspaceMachine.create({
      data: { workspaceId: a.workspaceId, ownerId: a.id, runnerId: secondary.id, workDir: '/srv/secondary', position: 1, schedulingMode: 'MANUAL' },
    });
    const query = `workspaceId=${a.workspaceId}`;
    const byDefault = await eligibility(a, query);
    assert.equal(byDefault.status, 200, byDefault.text);
    assert.deepEqual([byDefault.json.eligible, byDefault.json.reason], [true, null]);

    const onSecondary = await eligibility(a, `${query}&runnerId=${secondary.id}`);
    assert.equal(onSecondary.status, 200, onSecondary.text);
    assert.deepEqual([onSecondary.json.eligible, onSecondary.json.reason], [false, 'OPENCODE_NOT_INSTALLED']);

    await db.workspaceMachine.update({ where: { id: attachment.id }, data: { deletedAt: new Date() } });
    assert.equal((await eligibility(a, `${query}&runnerId=${secondary.id}`)).status, 400);
  });

  await t.test('4. managed runner with Cloud trial off: built-in keyless OpenCode is refused MODEL_UNAVAILABLE', async () => {
    const cloud = await owner('cloud-opencode');
    await db.runner.update({
      where: { id: cloud.runnerId },
      data: { capabilities: ['provider:opencode'] },
    });
    await db.managedRunner.create({
      data: {
        ownerId: cloud.id,
        runnerId: cloud.runnerId,
        clusterKey: `test-cluster-${RUN}`,
        namespace: 'orbit-cloud',
        pvcName: `mr-data-${cloud.runnerId}`,
      },
    });
    await refusedWithNothingWritten(
      cloud,
      await create(cloud, { engine: 'opencode', provider: 'opencode', model: OPENCODE_FREE_DEFAULT_MODEL }),
      409,
      'MODEL_UNAVAILABLE',
    );
  });

  await t.test('5. Preparing managed runner with Cloud trial on: eligible, consentable, and queueable before first heartbeat; strict afterwards', async () => {
    const cloudServer = await startApiserver(url, jwtSecret, { ORBIT_OPENCODE_FREE_TRIAL_CLOUD: 'true' });
    try {
      const id = randomUUID();
      const email = `free-trial-create-preparing-${RUN}-${(n += 1)}@free-trial.invalid`;
      await db.user.create({ data: { id, email, name: 'free-trial preparing', role: 'MEMBER' } });
      const runnerId = randomUUID();
      await db.runner.create({
        data: {
          id: runnerId,
          ownerId: id,
          name: `free-trial-preparing-${RUN}-${(n += 1)}`,
          tokenHash: sha256(randomUUID()),
          status: 'OFFLINE',
          // Brand-new Preparing managed runner: no heartbeat / engines reported yet.
          engines: null as never,
        },
      });
      await db.managedRunner.create({
        data: {
          ownerId: id,
          runnerId,
          clusterKey: `test-cluster-${RUN}`,
          namespace: 'orbit-cloud',
          pvcName: `mr-data-${runnerId}`,
          managementState: 'STARTING',
        },
      });
      const workspaceId = await workspace(id, runnerId, {});
      const prep: Owner = { id, login: await jwt.signAsync({ sub: id, email }), runnerId, workspaceId };

      const before = await call(cloudServer, 'GET', `/api/free-model-trial?runnerId=${runnerId}&workspaceId=${workspaceId}`, prep.login);
      assert.equal(before.status, 200, before.text);
      assert.equal(before.json.eligible, true, before.text);
      assert.equal(before.json.reason, null);
      assert.equal(before.json.consented, false);

      // Without consent: refused FREE_TRIAL_CONSENT_REQUIRED, nothing written.
      await refusedWithNothingWritten(
        prep,
        await call(cloudServer, 'POST', '/api/sessions', prep.login, { prompt: 'Hello while preparing', workspaceId, freeTrial: true }),
        409,
        'FREE_TRIAL_CONSENT_REQUIRED',
      );

      // With consent while still Preparing: queued as freeTrial=true and consent recorded.
      const queued = await call(cloudServer, 'POST', '/api/sessions', prep.login, {
        prompt: 'Hello while preparing',
        workspaceId,
        freeTrial: true,
        freeTrialConsent: true,
      });
      assert.equal(queued.status, 201, queued.text.slice(0, 600));
      assert.equal(queued.json.freeTrial, true);
      assert.deepEqual(await sessionRow(queued.json.id), TRIAL_ROW);
      assert.ok((await consentedAt(prep)) instanceof Date, 'consent recorded while Preparing');

      // Once a heartbeat reports engines without OpenCode, eligibility falls back strictly to OPENCODE_NOT_INSTALLED.
      await db.runner.update({
        where: { id: runnerId },
        data: {
          status: 'ONLINE',
          lastHeartbeatAt: new Date(),
          engines: [{ engine: 'claude', installed: true, version: '2.1.0', auth: 'no' }] as never,
        },
      });
      const afterMissing = await call(cloudServer, 'GET', `/api/free-model-trial?runnerId=${runnerId}&workspaceId=${workspaceId}`, prep.login);
      assert.equal(afterMissing.status, 200, afterMissing.text);
      assert.deepEqual([afterMissing.json.eligible, afterMissing.json.reason], [false, 'OPENCODE_NOT_INSTALLED']);
      const refusedAfter = await call(cloudServer, 'POST', '/api/sessions', prep.login, {
        prompt: 'Should fail after missing OpenCode',
        workspaceId,
        freeTrial: true,
      });
      assert.equal(refusedAfter.status, 409, refusedAfter.text.slice(0, 600));
      assert.deepEqual([refusedAfter.json.code, refusedAfter.json.reason], ['FREE_TRIAL_NOT_ELIGIBLE', 'OPENCODE_NOT_INSTALLED']);
    } finally {
      await cloudServer.stop();
    }
  });
});
