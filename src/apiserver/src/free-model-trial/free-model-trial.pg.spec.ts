/**
 * GET /api/free-model-trial?runnerId=… (free-model-trial.ts): the OpenCode free-model trial is offered only to an
 * owner with no real model, on a runner of theirs that reports OpenCode installed without an installation error.
 * Held against the production apiserver — `build/main.js`, the whole AppModule — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty. Each case is an owner of its own:
 *
 *   1. no signed-in engine (`no` and `unknown` alike), no key, no pool, OpenCode installed → eligible, with the
 *      eight free models and DeepSeek V4.1 Flash as the default; a disabled key changes nothing;
 *   2. a login engine signed in on the runner asked about, on another runner of the owner's, or only for one
 *      of its added accounts → ENGINE_SIGNED_IN;
 *   3. an enabled key of the owner's own → MODEL_KEY;
 *   4. an account pool the owner owns, or a shared pool they are a person in → ACCOUNT_POOL;
 *   5. OpenCode missing from the report, reported not installed, never reported at all → OPENCODE_NOT_INSTALLED;
 *      reported with an installation error → OPENCODE_INSTALLATION_ERROR;
 *   6. a managed (Cloud) runner with OpenCode installed → MANAGED_RUNNER while ORBIT_OPENCODE_FREE_TRIAL_CLOUD is unset,
 *      as it ships, and POST /api/sessions refuses a trial there (FREE_TRIAL_NOT_ELIGIBLE) and a first session on a login
 *      engine (MODEL_UNAVAILABLE); on a second server started with it `true`: eligible, the login-engine sessions are
 *      refused exactly the same, and a trial session is created. OpenCode named with no key answers the same either way;
 *   7. another account's runner answers 404, as an id that names nothing does; no runnerId is a 400; no login 401.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/free-model-trial/free-model-trial.pg.spec.ts
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { OPENCODE_FREE_DEFAULT_MODEL, OPENCODE_FREE_MODELS, type FreeModelTrialEligibility } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

type Engine = Record<string, unknown>;
const OPENCODE: Engine = { engine: 'opencode', installed: true, version: '1.19.6', auth: 'unknown', openCodeNoKey: true };
const CLAUDE_OUT: Engine = { engine: 'claude', installed: true, version: '2.1.0', auth: 'no' };
const CODEX_UNKNOWN: Engine = { engine: 'codex', installed: true, version: '0.80.0', auth: 'unknown' };
/** A machine with OpenCode and nothing signed in: Claude Code signed out, Codex's probe without an answer. */
const NOTHING_SIGNED_IN: Engine[] = [CLAUDE_OUT, CODEX_UNKNOWN, OPENCODE];

test('the free-model trial eligibility read: offered only to an owner with no real model, on a runner with OpenCode', {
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

  const jwtSecret = `free-model-trial-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  // The Cloud switch as it ships: unset (startApiserver hands the child this process's environment).
  delete process.env.ORBIT_OPENCODE_FREE_TRIAL_CLOUD;
  server = await startApiserver(url, jwtSecret);

  let n = 0;
  async function owner(label: string): Promise<{ id: string; login: string }> {
    const id = randomUUID();
    const email = `free-trial-${label}-${RUN}-${(n += 1)}@free-trial.invalid`;
    await db.user.create({ data: { id, email, name: `free-trial ${label}`, role: 'MEMBER' } });
    return { id, login: await jwt.signAsync({ sub: id, email }) };
  }
  async function runner(ownerId: string, engines: Engine[] | null): Promise<string> {
    const id = randomUUID();
    await db.runner.create({
      data: {
        id, ownerId, name: `free-trial-${RUN}-${(n += 1)}`, tokenHash: sha256(randomUUID()),
        ...(engines ? { engines: engines as never } : {}),
      },
    });
    return id;
  }
  async function key(ownerId: string, enabled: boolean): Promise<void> {
    await db.modelProvider.create({
      data: {
        slug: `free-trial-key-${RUN}-${(n += 1)}`, label: 'DeepSeek', runtime: 'claude',
        baseUrl: 'https://api.deepseek.com/anthropic', apiKeyEnc: 'iv:tag:ct', ownerId, enabled,
      },
    });
  }
  const read = (login: string | undefined, runnerId?: string): Promise<Reply> =>
    call(server!, 'GET', `/api/free-model-trial${runnerId === undefined ? '' : `?runnerId=${runnerId}`}`, login);
  async function answer(login: string, runnerId: string): Promise<Pick<FreeModelTrialEligibility, 'eligible' | 'reason'>> {
    const reply = await read(login, runnerId);
    assert.equal(reply.status, 200, reply.text.slice(0, 600));
    return { eligible: reply.json.eligible, reason: reply.json.reason };
  }
  const NOT = (reason: string) => ({ eligible: false, reason });

  await t.test('1. no signed-in engine, no key, no pool, OpenCode installed: eligible, with the free models', async () => {
    const a = await owner('none');
    const at = await runner(a.id, NOTHING_SIGNED_IN);
    const reply = await read(a.login, at);
    assert.equal(reply.status, 200, reply.text.slice(0, 600));
    assert.deepEqual(reply.json, {
      eligible: true,
      reason: null,
      consented: false,
      models: OPENCODE_FREE_MODELS,
      defaultModel: OPENCODE_FREE_DEFAULT_MODEL,
    });
    assert.equal(reply.json.defaultModel, 'opencode/deepseek-v4.1-flash-free');

    const disabled = await owner('disabled-key');
    await key(disabled.id, false);
    assert.deepEqual(await answer(disabled.login, await runner(disabled.id, NOTHING_SIGNED_IN)), { eligible: true, reason: null });
  });

  await t.test('2. a login engine signed in anywhere of the owner\'s: ENGINE_SIGNED_IN', async () => {
    for (const engine of ['claude', 'codex', 'kimi', 'antigravity', 'cursor']) {
      const a = await owner(`signed-in-${engine}`);
      const at = await runner(a.id, [{ engine, installed: true, auth: 'yes' }, OPENCODE]);
      assert.deepEqual(await answer(a.login, at), NOT('ENGINE_SIGNED_IN'), `${engine} signed in on the runner asked about`);
    }

    const elsewhere = await owner('signed-in-elsewhere');
    const at = await runner(elsewhere.id, NOTHING_SIGNED_IN);
    await runner(elsewhere.id, [{ engine: 'claude', installed: true, auth: 'yes' }]);
    assert.deepEqual(await answer(elsewhere.login, at), NOT('ENGINE_SIGNED_IN'), 'Claude Code signed in on another runner of theirs');

    const account = await owner('signed-in-account');
    const accountAt = await runner(account.id, [
      {
        engine: 'codex', installed: true, auth: 'no',
        accounts: [
          { id: 'default', auth: 'no', home: '/home/dev/.codex' },
          { id: '0a1b2c3d', auth: 'yes', home: '/home/dev/.orbit/codex-accounts/0a1b2c3d', name: 'Work' },
        ],
      },
      OPENCODE,
    ]);
    assert.deepEqual(await answer(account.login, accountAt), NOT('ENGINE_SIGNED_IN'), 'only an added Codex account signed in');
  });

  await t.test('3. an enabled key of the owner\'s own: MODEL_KEY', async () => {
    const a = await owner('key');
    await key(a.id, true);
    assert.deepEqual(await answer(a.login, await runner(a.id, NOTHING_SIGNED_IN)), NOT('MODEL_KEY'));
  });

  await t.test('4. an account pool, owned or shared with them: ACCOUNT_POOL', async () => {
    const a = await owner('own-pool');
    await db.providerPool.create({ data: { slug: `free-trial-pool-${RUN}-${(n += 1)}`, label: 'Pool', ownerId: a.id } });
    assert.deepEqual(await answer(a.login, await runner(a.id, NOTHING_SIGNED_IN)), NOT('ACCOUNT_POOL'), 'a pool of their own');

    const admin = await owner('shared-pool-admin');
    const pool = await db.providerPool.create({
      data: { slug: `free-trial-shared-${RUN}-${(n += 1)}`, label: 'Team', ownerId: admin.id, engine: 'codex', shared: true },
    });
    const member = await owner('shared-pool-member');
    await db.providerPoolPerson.create({ data: { poolId: pool.id, userId: member.id, role: 'MEMBER' } });
    assert.deepEqual(await answer(member.login, await runner(member.id, NOTHING_SIGNED_IN)), NOT('ACCOUNT_POOL'), 'a person in a shared pool');
  });

  await t.test('5. OpenCode missing or with an installation error on the runner: not eligible', async () => {
    const a = await owner('no-opencode');
    assert.deepEqual(await answer(a.login, await runner(a.id, [CLAUDE_OUT, CODEX_UNKNOWN])), NOT('OPENCODE_NOT_INSTALLED'), 'not in the report');
    assert.deepEqual(
      await answer(a.login, await runner(a.id, [CLAUDE_OUT, { engine: 'opencode', installed: false, auth: 'unknown' }])),
      NOT('OPENCODE_NOT_INSTALLED'),
      'reported not installed',
    );
    assert.deepEqual(await answer(a.login, await runner(a.id, null)), NOT('OPENCODE_NOT_INSTALLED'), 'nothing reported yet');
    assert.deepEqual(
      await answer(a.login, await runner(a.id, [CLAUDE_OUT, { ...OPENCODE, installationError: 'OpenCode 1.19.6 cannot run on this platform' }])),
      NOT('OPENCODE_INSTALLATION_ERROR'),
      'reported with an installation error',
    );
  });

  await t.test('6. a managed (Cloud) runner with OpenCode installed: MANAGED_RUNNER unless the Cloud switch is on', async () => {
    /** An owner with no real model and their managed runner: OpenCode installed and advertised, no login engine signed
     *  in (Claude Code's and Codex's probes without an answer, as on a fresh managed runner), and a workspace on it. */
    async function cloudOwner(label: string) {
      const a = await owner(label);
      const at = await runner(a.id, [{ ...CLAUDE_OUT, auth: 'unknown' }, CODEX_UNKNOWN, OPENCODE]);
      await db.runner.update({ where: { id: at }, data: { status: 'ONLINE', lastHeartbeatAt: new Date(), capabilities: ['provider:opencode'] } });
      await db.managedRunner.create({
        data: { ownerId: a.id, runnerId: at, clusterKey: `free-trial-${RUN}`, namespace: 'free-trial', pvcName: `mr-data-${at}` },
      });
      const workspaceId = (await db.workspace.create({
        data: { ownerId: a.id, runnerId: at, name: `free-trial-cloud-${RUN}-${(n += 1)}`, workDir: '/home/orbit/free-trial-cloud' },
        select: { id: true },
      })).id;
      return {
        ...a,
        at,
        create: (on: Apiserver, body: Record<string, unknown>) =>
          call(on, 'POST', '/api/sessions', a.login, { prompt: 'Explain this repository', workspaceId, ...body }),
        sessions: () => db.session.count({ where: { ownerId: a.id } }),
      };
    }
    /** Sessions that are not a trial, on a login engine: the default (the Claude Code floor) and Claude Code named. */
    const NOT_TRIAL = [{}, { provider: 'claude' }, { engine: 'codex', provider: 'codex' }];
    async function refusedAsBefore(c: Awaited<ReturnType<typeof cloudOwner>>, on: Apiserver, label: string) {
      for (const body of NOT_TRIAL) {
        const plain = await c.create(on, body);
        assert.equal(plain.status, 409, `${label}, ${JSON.stringify(body)}: ${plain.text.slice(0, 600)}`);
        assert.equal(plain.json.code, 'MODEL_UNAVAILABLE', `${label}, ${JSON.stringify(body)}: refused as before`);
      }
      assert.equal(await c.sessions(), 0, `${label}: nothing was created`);
    }

    const a = await cloudOwner('managed');
    assert.deepEqual(await answer(a.login, a.at), NOT('MANAGED_RUNNER'), 'the switch unset');
    const trialOff = await a.create(server!, { freeTrial: true, freeTrialConsent: true });
    assert.equal(trialOff.status, 409, trialOff.text.slice(0, 600));
    assert.deepEqual([trialOff.json.code, trialOff.json.reason], ['FREE_TRIAL_NOT_ELIGIBLE', 'MANAGED_RUNNER'], 'switch unset: no trial on Cloud');
    await refusedAsBefore(a, server!, 'switch unset');

    // OpenCode named outright, with no key: what the switch does not decide. Session create counts OpenCode's own
    // configuration as the session's own credential (credential kind `opencode`), so it answers the same either way.
    const plainOff = await cloudOwner('managed-opencode-off');
    const openCodeOff = await plainOff.create(server!, { engine: 'opencode', provider: 'opencode' });

    // The same kind of rows read by a server started with ORBIT_OPENCODE_FREE_TRIAL_CLOUD=true.
    const on = await startApiserver(url, jwtSecret, { ORBIT_OPENCODE_FREE_TRIAL_CLOUD: 'true' });
    try {
      const reply = await call(on, 'GET', `/api/free-model-trial?runnerId=${a.at}`, a.login);
      assert.equal(reply.status, 200, reply.text.slice(0, 600));
      assert.deepEqual({ eligible: reply.json.eligible, reason: reply.json.reason }, { eligible: true, reason: null }, 'the switch on');
      // A session that is not a trial still needs a sign-in or a key there, refused exactly as with the switch unset.
      await refusedAsBefore(a, on, 'switch on');
      // The trial session is taken, on OpenCode with the default free model pinned.
      const trial = await a.create(on, { freeTrial: true, freeTrialConsent: true });
      assert.equal(trial.status, 201, trial.text.slice(0, 600));
      assert.deepEqual(
        [trial.json.freeTrial, trial.json.engine, trial.json.provider, trial.json.model],
        [true, 'opencode', 'opencode', OPENCODE_FREE_DEFAULT_MODEL],
      );

      const plainOn = await cloudOwner('managed-opencode-on');
      const openCodeOn = await plainOn.create(on, { engine: 'opencode', provider: 'opencode' });
      assert.equal(openCodeOn.status, openCodeOff.status, 'OpenCode named with no key: the same answer, switch on or off');
      assert.equal(openCodeOn.json.code, openCodeOff.json.code);
      assert.equal(openCodeOn.json.freeTrial ?? false, false, 'and never a trial session');
    } finally {
      await on.stop();
    }
    assert.deepEqual(await answer(a.login, a.at), NOT('MANAGED_RUNNER'), 'the first server, still unset');
  });

  await t.test('7. another account\'s runner is 404, no runnerId 400, no login 401', async () => {
    const a = await owner('door-a');
    const b = await owner('door-b');
    const aRunner = await runner(a.id, NOTHING_SIGNED_IN);
    assert.equal((await read(b.login, aRunner)).status, 404);
    assert.equal((await read(b.login, randomUUID())).status, 404);
    assert.equal((await read(b.login)).status, 400);
    assert.equal((await read(undefined, aRunner)).status, 401);
  });
});
