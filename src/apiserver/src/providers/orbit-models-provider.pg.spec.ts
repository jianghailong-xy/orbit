/**
 * Orbit's own models as a provider (docs/orbit-models-design.md §3, §5.1, §5.4), on real PostgreSQL:
 *
 *  (1) The offer: a person with no model of their own is offered them, on their own runner and on Orbit Cloud, before
 *      OpenCode's free models. A sign-in, a key, a pool or a credential in the workspace each take the offer away, as a
 *      runner without OpenCode, a team's account and the switch turned off do.
 *  (2) Orbit Cloud: a runner with nothing signed in is READY once the person has accepted, and takes a first session. So
 *      it does on the Free plan with its limits enforced and both registered machines taken, at Free's size.
 *  (3) One press: after the acceptance a session that names nothing starts on them, and what its runner is handed at the
 *      claim, the reclaim and a provider switch is the gateway's address and a token, never Orbit's key.
 *  (4) Once the person connects a model of their own, the next session starts there.
 *  (5) The lists: the picker names them after the acceptance; an agent reads them before it too, as not accepted.
 *  (6) The router and the failover: a candidate for a SubAgent of a session on them, and of no other session.
 *
 * It only adds rows, under ids of its own.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/orbit-models-provider.pg.spec.ts
 */

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { ConflictException } from '@nestjs/common';
import type { ManagedRunner, PrismaClient, Runner } from '@prisma/client';
import { AgentProvider, MODEL_UNAVAILABLE, RunStatus, type ClaimedSession, type SubagentDecision } from '@orbit/shared';
import { Client } from 'pg';

import { checkRegisteredRunnerLimit } from '../accounts/billing-limits';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from '../accounts/billing-switch';
import { sha256 } from '../common/crypto.util';
import { OPENCODE_FREE_TRIAL_CLOUD_ENV } from '../free-model-trial/free-model-trial-cloud-switch';
import { FreeModelTrialController } from '../free-model-trial/free-model-trial.controller';
import { readReservation } from '../managed-runners/managed-runner-capacity';
import { ManagedRunnerManager } from '../managed-runners/managed-runner-manager';
import type { ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { withCloudMachineTier } from '../managed-runners/managed-runner-size';
import { ManagedRunnerWorker } from '../managed-runners/managed-runner-worker';
import { ManagedRunnerService } from '../managed-runners/managed-runner.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { RunnerSubagentsController } from '../runner-api/runner-subagents.controller';
import { SubagentFallbackDto, SubagentRunCreateDto } from '../runner-api/subagent-run';
import { workspaceProviderView } from '../runner-api/workspace-providers';
import { SessionsService } from '../sessions/sessions.service';
import '../test-support/dequeue-under-lease';
import { fixtureFacts } from '../test-support/session-word';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { installManagedRunnerAdmission } from '../test-support/managed-runner-admission.fixture';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG } from './orbit-models';
import { acceptOrbitModelsCredit } from './orbit-models-credit';
import { ProviderPlanUsageService } from './plan-usage.service';
import { encryptSecret } from './provider-crypto';
import { ProvidersService } from './providers.service';

const PG_URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY ??= 'orbit-models-provider-spec';

const ORBIT_KEY = `sk-orbits-own-${randomUUID()}`;
const MODEL = 'deepseek-flash';
const TOKEN = /^orbit-gwm-[A-Za-z0-9_-]{43}$/;

const realtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as RealtimeService;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };
const engine = (name: string, change: Record<string, unknown> = {}) => ({ engine: name, installed: true, auth: 'no', ...change });
/** A machine with the engines Orbit Cloud's image has and nothing signed in. */
const NOTHING_SIGNED_IN = [engine('claude'), engine('codex'), engine('opencode', { auth: 'unknown' })];
const wire = (value: unknown) => JSON.stringify(value ?? null, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

interface Machine { runnerId: string; workspaceId: string }

test("Orbit's own models as a provider, on real PostgreSQL", { skip: !PG_URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const saved = [ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, OPENCODE_FREE_TRIAL_CLOUD_ENV, BILLING_ENABLED_ENV, BILLING_LIMITS_ENV].map((name) => [name, process.env[name]] as const);
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = ORBIT_KEY;
  delete process.env[OPENCODE_FREE_TRIAL_CLOUD_ENV];
  t.after(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const usage = new ProviderPlanUsageService(realtime);
  const queue = new QueueService(prisma, realtime, usage);
  const sessions = new SessionsService(prisma, queue, realtime);
  const providers = new ProvidersService(prisma, realtime, usage);
  const trial = new FreeModelTrialController(prisma);
  const subagents = new RunnerSubagentsController(prisma, queue, usage);
  const runnerApi = new RunnerApiController(
    db as never, queue as never, realtime as never, {} as never, { issue: async () => 'orchestration-credential' } as never, {} as never,
  );
  const dequeue = (runnerApi as unknown as {
    dequeueTurn(sessionId: string, runnerId: string, leaseGeneration: string | null): Promise<{ kind: string; env?: Record<string, string> } | null>;
  }).dequeueTurn.bind(runnerApi);

  async function person(label: string): Promise<string> {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${label}-${id}@orbit-models.invalid`, name: label, passwordHash: 'x', preferences: { modelRouting: true, optimizeFor: 'cost' } } });
    return id;
  }
  async function machine(ownerId: string, engines: unknown[] = NOTHING_SIGNED_IN, env: Record<string, string> = {}): Promise<Machine> {
    const [runnerId, workspaceId] = [randomUUID(), randomUUID()];
    await db.runner.create({
      data: {
        id: runnerId, ownerId, name: 'a runner', tokenHash: sha256(runnerId), status: 'ONLINE', maxConcurrent: 4,
        lastHeartbeatAt: new Date(), engines: engines as never, capabilities: ['provider:opencode'], capabilitiesReportedAt: new Date(),
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `agent-${workspaceId.slice(-8)}`, enabled: true, workDir: '/tmp/om', env } });
    await db.workspaceMachine.create({ data: { workspaceId, ownerId, runnerId, workDir: '/tmp/om' } });
    return { runnerId, workspaceId };
  }
  const key = (ownerId: string, change: { modelTiers?: Record<string, string> } = {}) => db.modelProvider.create({
    data: {
      slug: `key-${randomUUID().slice(-12)}`, label: 'My DeepSeek', runtime: 'claude', baseUrl: 'https://api.deepseek.com/anthropic',
      apiKeyEnc: encryptSecret('sk-my-own'), models: [{ value: 'my-model', label: 'My model' }], defaultModel: 'my-model', ownerId, ...change,
    },
  });
  const accept = (userId: string) => acceptOrbitModelsCredit(prisma, userId, new Date());
  const offerOn = async (ownerId: string, at: Machine) =>
    (await trial.eligibility({ userId: ownerId, ownerId } as never, at.runnerId, at.workspaceId)).orbitModels;
  const verdict = async (ownerId: string, at: Machine) => {
    const offer = await offerOn(ownerId, at);
    return offer && { eligible: offer.eligible, reason: offer.reason };
  };
  const sessionRow = (id: string) => db.session.findUniqueOrThrow({ where: { id }, select: { provider: true, engine: true, providerBuiltin: true } });
  const ON_ORBIT_MODELS = { provider: ORBIT_MODELS_PROVIDER_SLUG, engine: 'opencode', providerBuiltin: true };

  /** Everything the runners of these people were handed. */
  const handed: unknown[] = [];
  const claimOn = async (at: Machine): Promise<ClaimedSession> => {
    const claimed = await queue.claimSessionForRunner(
      { id: at.runnerId, supportedProviders: [AgentProvider.CLAUDE, AgentProvider.CODEX, AgentProvider.OPENCODE] });
    handed.push(claimed);
    assert.ok(claimed, 'the runner was handed nothing');
    return claimed;
  };
  /** OpenCode's config in what a runner was handed: the gateway, and a token where a key would be. */
  const gatewayToken = (env: Record<string, string> | undefined): string => {
    const options = JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? '{}').provider?.[`orbit-${ORBIT_MODELS_PROVIDER_SLUG}`]?.options;
    assert.match(options?.baseURL ?? '', /\/api\/gw\/models\/v1$/, wire(env));
    assert.match(options.apiKey, TOKEN);
    return options.apiKey;
  };

  // Orbit Cloud: the manager on the test's clock over the fake cluster, as free-model-trial-cloud.pg.spec.ts drives it.
  const profile = testManagedRunnerProfile();
  const cluster = installManagedRunnerAdmission(new FakeKubeCluster(profile.kubernetes.namespace), prisma, profile);
  const clock = { ms: Date.now() };
  const now = () => new Date(clock.ms);
  const manager = new ManagedRunnerManager(prisma, cluster.client(), profile, { holder: 'orbit-models', now, random: () => 0.5, log: quiet });
  const runtime: ManagedRunnerRuntime = { available: true, profile, manager, worker: new ManagedRunnerWorker(manager, 60_000, quiet) };
  const managed = new ManagedRunnerService(prisma, { enabled: true, problem: null }, runtime);
  const mappingOf = async (ownerId: string): Promise<ManagedRunner> => (await db.managedRunner.findFirst({ where: { ownerId } }))!;
  async function cloud(ownerId: string) {
    await managed.signedIn({ id: ownerId });
    const mapping = await mappingOf(ownerId);
    const pass = () => manager.reconcile(mapping.id);
    for (let i = 0; i < 4 && !(await mappingOf(ownerId)).podUid; i += 1) await pass();
    const workspace = await db.workspace.create({ data: { ownerId, runnerId: mapping.runnerId, name: 'cloud-agent', workDir: '/home/orbit/x' } });
    await db.workspaceMachine.create({ data: { workspaceId: workspace.id, ownerId, runnerId: mapping.runnerId, workDir: '/home/orbit/x' } });
    const beat = (engines: unknown[] = NOTHING_SIGNED_IN) => {
      clock.ms += 1_000;
      return db.runner.update({
        where: { id: mapping.runnerId },
        data: { status: 'ONLINE', lastHeartbeatAt: now(), engines: engines as never, capabilities: ['provider:opencode'], capabilitiesReportedAt: now() },
      });
    };
    return { runnerId: mapping.runnerId, workspaceId: workspace.id, pass, beat };
  }

  const onOwnRunner = async (ownerId: string, engines?: unknown[], env?: Record<string, string>) => machine(ownerId, engines, env);
  const onCloud = async (ownerId: string, engines?: unknown[], env?: Record<string, string>) => {
    const at = await cloud(ownerId);
    await at.beat(engines);
    if (env) await db.workspace.update({ where: { id: at.workspaceId }, data: { env } });
    return at;
  };
  for (const [where, on] of [['their own runner', onOwnRunner], ['Orbit Cloud', onCloud]] as const) {
    await t.test(`(1) on ${where}: offered to a person with no model of their own, and to nobody who has one of any kind`, async () => {
      const nobody = await person('no-model');
      const at = await on(nobody);
      assert.deepEqual(await offerOn(nobody, at), {
        eligible: true, reason: null, accepted: false, provider: ORBIT_MODELS_PROVIDER_SLUG, defaultModel: MODEL,
        models: [{ value: MODEL, label: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000 }],
      });

      const signedIn = await person('signed-in');
      assert.deepEqual(
        await verdict(signedIn, await on(signedIn, [engine('claude', { auth: 'yes' }), engine('opencode')])),
        { eligible: false, reason: 'ENGINE_SIGNED_IN' });
      const elsewhere = await person('signed-in-elsewhere');
      await machine(elsewhere, [engine('codex', { auth: 'yes' })]);
      assert.deepEqual(await verdict(elsewhere, await on(elsewhere)), { eligible: false, reason: 'ENGINE_SIGNED_IN' });

      const withKey = await person('with-key');
      await key(withKey);
      assert.deepEqual(await verdict(withKey, await on(withKey)), { eligible: false, reason: 'MODEL_KEY' });

      const withPool = await person('with-pool');
      await db.providerPool.create({ data: { slug: `pool-${withPool.slice(-12)}`, label: 'My pool', ownerId: withPool, engine: 'claude' } });
      assert.deepEqual(await verdict(withPool, await on(withPool)), { eligible: false, reason: 'ACCOUNT_POOL' });

      const withEnv = await person('with-workspace-credential');
      assert.deepEqual(
        await verdict(withEnv, await on(withEnv, undefined, { ANTHROPIC_API_KEY: 'sk-ant-mine' })),
        { eligible: false, reason: 'WORKSPACE_CREDENTIAL' });

      const noOpenCode = await person('no-opencode');
      assert.deepEqual(await verdict(noOpenCode, await on(noOpenCode, [engine('claude')])), { eligible: false, reason: 'OPENCODE_NOT_INSTALLED' });

      process.env[ORBIT_MODELS_FLAG] = 'false';
      try {
        assert.equal(await offerOn(nobody, at), undefined, 'switched off, the answer does not name them');
      } finally {
        process.env[ORBIT_MODELS_FLAG] = 'true';
      }
    });
  }

  await t.test('(2) Orbit Cloud: READY once the person has accepted, and their first session is taken', async () => {
    const ownerId = await person('cloud');
    const at = await cloud(ownerId);
    // While the runner prepares, the offer already stands: one press is enough.
    assert.deepEqual(await verdict(ownerId, at), { eligible: true, reason: null });
    await at.beat();
    assert.equal(await at.pass(), 'WAITING', 'nothing to run on before the acceptance');
    assert.equal(((await mappingOf(ownerId)).lastError as { code: string }).code, MODEL_UNAVAILABLE);
    await assert.rejects(
      sessions.create(ownerId, { prompt: 'hello', title: 'too early', workspaceId: at.workspaceId }),
      ConflictException);
    assert.equal((await managed.status(ownerId)).firstSessionProvider, null);

    await accept(ownerId);
    await at.beat();
    assert.equal(await at.pass(), 'READY');
    assert.equal((await mappingOf(ownerId)).initialProvider, ORBIT_MODELS_PROVIDER_SLUG);
    assert.equal((await managed.status(ownerId)).firstSessionProvider, ORBIT_MODELS_PROVIDER_SLUG);
    const first = await sessions.create(ownerId, { prompt: 'hello', title: 'first', workspaceId: at.workspaceId });
    assert.deepEqual(await sessionRow(first.id), ON_ORBIT_MODELS);

    // Signed in there since: neither the status nor the next session is on the free credit.
    await at.beat([engine('claude', { auth: 'yes' }), engine('codex'), engine('opencode')]);
    assert.equal((await managed.status(ownerId)).firstSessionProvider, 'claude');
    const next = await sessions.create(ownerId, { prompt: 'hello', title: 'next', workspaceId: at.workspaceId });
    assert.equal((await sessionRow(next.id)).provider, 'claude');
    const made = await sessions.create(ownerId, { prompt: 'hello', title: 'a new agent', assignedRunnerId: at.runnerId, newWorkspace: { workDir: '/home/orbit/new' } } as never);
    assert.equal((await sessionRow(made.id)).provider, 'claude');
  });

  await t.test('(2) Orbit Cloud: accepted while the runner still prepares, the first session waits for it', async () => {
    const ownerId = await person('cloud-preparing');
    const at = await cloud(ownerId);
    await accept(ownerId);
    const first = await sessions.create(ownerId, { prompt: 'hello', title: 'first', workspaceId: at.workspaceId });
    assert.deepEqual(await sessionRow(first.id), ON_ORBIT_MODELS);
  });

  for (const limits of ['record', 'enforce']) {
    await t.test(`(2) Orbit Cloud on the Free plan, limits ${limits}: the first message goes, with both registered machines taken`, async () => {
      process.env[BILLING_ENABLED_ENV] = 'true';
      process.env[BILLING_LIMITS_ENV] = limits;
      try {
        const ownerId = await person(`cloud-free-${limits}`);
        await machine(ownerId);
        await machine(ownerId);
        const third = checkRegisteredRunnerLimit(db as never, ownerId);
        if (limits === 'enforce') await assert.rejects(third, /up to 2 registered machines/);
        else assert.equal(await third, true, 'a third one is over the plan');

        const at = await cloud(ownerId);
        await accept(ownerId);
        await at.beat();
        assert.equal(await at.pass(), 'READY');
        const mapping = await mappingOf(ownerId);
        assert.equal(mapping.initialProvider, ORBIT_MODELS_PROVIDER_SLUG);
        assert.equal((await withCloudMachineTier(prisma, mapping)).planTier, 'FREE');
        assert.equal(readReservation(mapping.reservation)?.compute?.cpuMillis, 1_000, "Free's 2 cores, half of them requested");

        const first = await sessions.create(ownerId, { prompt: 'hello', title: 'first', workspaceId: at.workspaceId });
        assert.deepEqual(await sessionRow(first.id), ON_ORBIT_MODELS);
        const claimed = await claimOn(at);
        assert.equal(claimed.sessionId, first.id);
        gatewayToken(claimed.agent.env);
      } finally {
        delete process.env[BILLING_ENABLED_ENV];
        delete process.env[BILLING_LIMITS_ENV];
      }
    });
  }

  await t.test("(3) a claim, a reclaim and a provider switch hand the runner the gateway and a token, never Orbit's key", async () => {
    const ownerId = await person('dispatch');
    const at = await machine(ownerId);
    // Not before the person has accepted: naming them is refused, and nothing is written.
    await assert.rejects(sessions.create(ownerId, { prompt: 'hello', title: 'early', workspaceId: at.workspaceId, provider: ORBIT_MODELS_PROVIDER_SLUG }));
    assert.equal(await db.session.count({ where: { ownerId } }), 0);
    await accept(ownerId);

    const opened = await sessions.create(ownerId, { prompt: 'hello', title: 'one press', workspaceId: at.workspaceId });
    assert.deepEqual(await sessionRow(opened.id), ON_ORBIT_MODELS);
    const claimed = await claimOn(at);
    assert.equal(claimed.sessionId, opened.id);
    assert.equal(claimed.agent.provider, 'opencode');
    assert.equal(claimed.agent.model, `orbit-${ORBIT_MODELS_PROVIDER_SLUG}/${MODEL}`);
    const token = gatewayToken(claimed.agent.env);
    assert.deepEqual(
      await db.orbitModelToken.findMany({ where: { tokenHash: sha256(token) }, select: { sessionId: true, accountId: true, userId: true } }),
      [{ sessionId: opened.id, accountId: ownerId, userId: ownerId }], 'the token is this session\'s, and its person\'s');

    // The turn answered, the runner restarts and asks for its sessions again.
    await db.session.update({ where: { id: opened.id }, data: { ...fixtureFacts({ status: RunStatus.AWAITING_INPUT }), numTurns: 1, runtimeSessionId: randomUUID() } });
    const { sessions: rebuilt } = await runnerApi.reclaim({ id: at.runnerId, ownerId }, 'claude,codex,opencode');
    handed.push(rebuilt);
    gatewayToken(rebuilt.find((s) => s.sessionId === opened.id)?.agent.env);

    // A session on what OpenCode is set up with on the machine, switched to Orbit's models.
    const other = await db.session.create({
      data: {
        title: 'on their own OpenCode', prompt: 'hello', ownerId, creatorId: ownerId, workspaceId: at.workspaceId, assignedRunnerId: at.runnerId,
        provider: 'opencode', providerBuiltin: true, engine: 'opencode', model: 'ollama/local', permissionMode: 'default',
        numTurns: 1, runtimeSessionId: randomUUID(), startedAt: new Date(), ...fixtureFacts({ status: RunStatus.AWAITING_INPUT }),
      },
      select: { id: true },
    });
    const reload = async () => {
      for (let polls = 0; polls < 4; polls += 1) {
        const turn = await dequeue(other.id, at.runnerId, null);
        handed.push(turn);
        if (turn?.kind === 'reload') return turn;
      }
      return assert.fail('the inbox never handed out the reload');
    };
    await sessions.updateConfig(ownerId, other.id, { provider: ORBIT_MODELS_PROVIDER_SLUG });
    assert.deepEqual(await sessionRow(other.id), ON_ORBIT_MODELS);
    gatewayToken((await reload()).env);

    assert.ok(handed.length >= 3);
    assert.equal(wire(handed).includes(ORBIT_KEY), false, "Orbit's key was handed to a runner");
    for (const table of ['orbit_model_token', 'session', 'model_provider', 'conversation_turn', 'run_event', 'workspace']) {
      const { rows } = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" AS r WHERE strpos(r::text, $1) > 0`, [ORBIT_KEY]);
      assert.equal(rows[0].n, 0, `${table} holds Orbit's key`);
    }
  });

  await t.test('(4) once a person connects a key or signs in, the next session starts there and not on the credit', async () => {
    const start = async (ownerId: string, at: Machine) =>
      (await sessionRow((await sessions.create(ownerId, { prompt: 'hello', title: 'next', workspaceId: at.workspaceId })).id)).provider;

    const keyed = await person('connects-key');
    const at = await machine(keyed);
    await accept(keyed);
    assert.equal(await start(keyed, at), ORBIT_MODELS_PROVIDER_SLUG);
    const own = await key(keyed);
    assert.equal(await start(keyed, at), own.slug);
    // Asked for by name, they are still the person's to use.
    const named = await sessions.create(keyed, { prompt: 'hello', title: 'named', workspaceId: at.workspaceId, provider: ORBIT_MODELS_PROVIDER_SLUG });
    assert.equal((await sessionRow(named.id)).provider, ORBIT_MODELS_PROVIDER_SLUG);
    assert.equal(await start(keyed, at), own.slug, 'and the session after that one is on the key again');

    // An agent with no conversation of its own yet, and one made with the session.
    assert.equal(await start(keyed, await machine(keyed)), own.slug);
    const fresh = await sessions.create(keyed, {
      prompt: 'hello', title: 'a new agent', assignedRunnerId: at.runnerId, newWorkspace: { workDir: '/tmp/om-new' },
    } as never);
    assert.equal((await sessionRow(fresh.id)).provider, own.slug);

    const signs = await person('signs-in');
    const signsAt = await machine(signs);
    await accept(signs);
    assert.equal(await start(signs, signsAt), ORBIT_MODELS_PROVIDER_SLUG);
    await db.runner.update({ where: { id: signsAt.runnerId }, data: { engines: [engine('codex', { auth: 'yes' }), engine('opencode')] as never } });
    assert.equal(await start(signs, signsAt), 'codex');
  });

  await t.test("(5) the picker names them once accepted; an agent's list names them before that too, as not accepted", async () => {
    const ownerId = await person('lists');
    await machine(ownerId);
    const picker = async () => (await providers.listPublic(ownerId)).filter((row) => row.slug === ORBIT_MODELS_PROVIDER_SLUG);
    const agents = async (id = ownerId) => (await providers.listUsable(id)).filter((row) => row.slug === ORBIT_MODELS_PROVIDER_SLUG) as Array<{ accepted?: boolean; models?: unknown }>;
    assert.deepEqual(await picker(), []);
    assert.deepEqual((await agents()).map((row) => row.accepted), [false]);
    await accept(ownerId);
    const [shown] = await picker();
    assert.deepEqual((shown.models as Array<{ value: string }>).map((model) => model.value), [MODEL]);
    assert.deepEqual((await agents()).map((row) => row.accepted), [true]);

    const withKey = await person('lists-key');
    await key(withKey);
    assert.deepEqual(await agents(withKey), [], 'not named to an agent of a person with a model of their own');
    process.env[ORBIT_MODELS_FLAG] = 'false';
    try {
      assert.deepEqual([await picker(), await agents()], [[], []]);
    } finally {
      process.env[ORBIT_MODELS_FLAG] = 'true';
    }
  });

  await t.test('(6) the router and the failover: a candidate only for a SubAgent of a session already on them', async () => {
    const ownerId = await person('routing');
    await accept(ownerId);
    const at = await machine(ownerId);
    const runner = (await db.runner.findUniqueOrThrow({ where: { id: at.runnerId } })) as Runner;
    const own = await key(ownerId, { modelTiers: { 'my-model': 'M' } });
    const parentOn = async (provider: string) => (await db.session.create({
      data: {
        ownerId, creatorId: ownerId, workspaceId: at.workspaceId, assignedRunnerId: at.runnerId, title: 'the parent', prompt: 'hello', numTurns: 1,
        ...(provider === ORBIT_MODELS_PROVIDER_SLUG ? { ...ON_ORBIT_MODELS, model: MODEL } : { provider, providerBuiltin: false, engine: 'claude', model: 'my-model' }),
      },
      select: { id: true },
    })).id;
    const delegate = async (sessionId: string, fields: Partial<SubagentRunCreateDto> = {}) => {
      const run = await subagents.createSubagentRun(runner, sessionId, Object.assign(new SubagentRunCreateDto(), {
        type: 'general', definitionSource: 'builtin', toolUseId: `toolu_${randomUUID()}`, size: 'M', ...fields,
      }));
      handed.push(run);
      return run;
    };
    const candidates = (decision: SubagentDecision) => [decision.provider, ...(decision.fallbacks ?? []).map((next) => next.provider)];
    const fallback = async (sessionId: string, runId: string) => {
      const moved = await subagents.nextSubagentCandidate(runner, sessionId, runId,
        Object.assign(new SubagentFallbackDto(), { error: "You've hit your usage limit.", readonly: false }));
      handed.push(moved);
      return moved;
    };

    const elsewhere = await parentOn(own.slug);
    const fromKey = await delegate(elsewhere);
    assert.equal(fromKey.decision.provider, own.slug);
    assert.equal(candidates(fromKey.decision).includes(ORBIT_MODELS_PROVIDER_SLUG), false, wire(fromKey.decision));
    await assert.rejects(fallback(elsewhere, fromKey.runId), (error: unknown) =>
      error instanceof ConflictException && (error.getResponse() as { code: string }).code === 'NO_SUBAGENT_PROVIDER');
    // Not by name either.
    const asked = await delegate(elsewhere, { model: MODEL }).catch((error: unknown) => error as Error);
    if (!(asked instanceof Error)) assert.equal(candidates(asked.decision).includes(ORBIT_MODELS_PROVIDER_SLUG), false, wire(asked.decision));

    const onThem = await parentOn(ORBIT_MODELS_PROVIDER_SLUG);
    const fromOrbit = await delegate(onThem);
    assert.ok(candidates(fromOrbit.decision).includes(ORBIT_MODELS_PROVIDER_SLUG), wire(fromOrbit.decision));
    const execOf = async () => {
      if (fromOrbit.decision.provider === ORBIT_MODELS_PROVIDER_SLUG) return fromOrbit.exec;
      for (;;) {
        const moved = await fallback(onThem, fromOrbit.runId);
        if (moved.exec.model.endsWith(MODEL)) return moved.exec;
      }
    };
    gatewayToken((await execOf())?.env);

    // The same two sessions asking which providers they may delegate to.
    const view = async (onOrbitModels: boolean) => (await workspaceProviderView(db as never, {
      ownerId, requestedById: ownerId, workspace: at.workspaceId, planUsage: null, onOrbitModels,
    })).pairs.filter((pair) => pair.provider === ORBIT_MODELS_PROVIDER_SLUG).map((pair) => pair.usable);
    assert.deepEqual([await view(false), await view(true)], [[false], [true]]);
    assert.equal(wire(handed).includes(ORBIT_KEY), false, "Orbit's key was handed to a runner");
  });
});
